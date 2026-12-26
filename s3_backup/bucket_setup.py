"""Create or connect an S3 bucket, and check that backups can use it."""

import json
import logging
import re
import secrets
from pathlib import Path
from typing import Dict, List, Optional

import botocore.session
from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import func

from s3_backup.aws import explain, quick_client
from s3_backup.models import (
    S3BackupArchive, S3BackupProcessedFileRecord, S3BackupProcessingSession, S3BackupSessionNote
)

logger = logging.getLogger(__name__)

RULES_FILE = Path(__file__).parent / "lifecycle_policy.json"
CLASS_NAMES = {"GLACIER": "Glacier Flexible", "DEEP_ARCHIVE": "Deep Archive"}


def regions() -> List[dict]:
    """AWS's regions with their names, such as Canada West (Calgary)."""
    partitions = botocore.session.get_session().get_data("endpoints")["partitions"]
    found = next(p for p in partitions if p["partition"] == "aws")["regions"]
    return sorted(({"id": i, "name": r["description"]} for i, r in found.items()), key=lambda r: r["name"])


def suggested_name() -> str:
    return f"astrocat-backup-{secrets.token_hex(4)}"


def check_name(name: str):
    """Raise ValueError if AWS wouldn't accept this name for a new bucket."""
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", name):
        raise ValueError(
            "A bucket name has 3 to 63 lowercase letters, digits or hyphens, and starts and ends with a letter or digit"
        )


def policy(bucket: str) -> dict:
    """The AWS permissions AstroCat needs, for this bucket only."""
    return {
        "Version": "2012-10-17",
        "Statement": [
            {
                "Sid": "Bucket",
                "Effect": "Allow",
                "Action": [
                    "s3:CreateBucket",
                    "s3:ListBucket",
                    "s3:ListBucketVersions",
                    "s3:GetBucketPublicAccessBlock",
                    "s3:PutBucketPublicAccessBlock",
                    "s3:GetBucketVersioning",
                    "s3:PutBucketVersioning",
                    "s3:GetLifecycleConfiguration",
                    "s3:PutLifecycleConfiguration",
                ],
                "Resource": f"arn:aws:s3:::{bucket}",
            },
            {
                "Sid": "Files",
                "Effect": "Allow",
                "Action": [
                    "s3:PutObject",
                    "s3:PutObjectTagging",
                    "s3:AbortMultipartUpload",
                    "s3:GetObject",
                    "s3:GetObjectVersion",
                    "s3:RestoreObject",
                    "s3:DeleteObject",
                    "s3:DeleteObjectVersion",
                ],
                "Resource": f"arn:aws:s3:::{bucket}/*",
            },
        ],
    }


# ---- Storage rules ----

def storage_rules() -> List[dict]:
    return json.loads(RULES_FILE.read_text())["Rules"]


def storage_choices() -> List[dict]:
    """When files can move to cheaper storage. Each choice is a pair of tags with a rule for it."""
    choices = [{"id": "never/never", "days": 0, "text": "Keep in Standard storage"}]
    for rule in storage_rules():
        tags = {tag["Key"]: tag["Value"] for tag in rule["Filter"].get("And", {}).get("Tags", [])}
        if tags:
            moves = [f"{CLASS_NAMES[t['StorageClass']]} after {t['Days']} days" for t in rule["Transitions"]]
            choices.append({
                "id": f"{tags['archive_policy']}/{tags['backup_policy']}",
                "days": rule["Transitions"][0]["Days"],
                "text": ", then ".join(moves),
            })
    return sorted(choices, key=lambda c: (c["days"], len(c["text"])))


def apply_storage_rules(s3, bucket: str, rules: Optional[List[dict]] = None):
    """Add or update AstroCat's storage rules. Other rules on the bucket are kept."""
    rules = storage_rules() if rules is None else rules
    options = {}
    try:
        response = s3.get_bucket_lifecycle_configuration(Bucket=bucket)
        current = response["Rules"]
        # How to treat small files. Would go back to AWS's default otherwise
        if response.get("TransitionDefaultMinimumObjectSize"):
            options["TransitionDefaultMinimumObjectSize"] = response["TransitionDefaultMinimumObjectSize"]
    except ClientError as e:
        if e.response["Error"]["Code"] != "NoSuchLifecycleConfiguration":
            raise
        current = []
    names = {rule["ID"] for rule in rules}
    others = [rule for rule in current if rule.get("ID") not in names]
    s3.put_bucket_lifecycle_configuration(Bucket=bucket, LifecycleConfiguration={"Rules": others + rules}, **options)


# ---- The bucket ----

def find_region(bucket: str, region: str) -> str:
    """The region a bucket is in. Raises ClientError if it can't be used."""
    try:
        response = quick_client("s3", region).head_bucket(Bucket=bucket)
        return response.get("BucketRegion") or region
    except ClientError as e:
        found = e.response["ResponseMetadata"].get("HTTPHeaders", {}).get("x-amz-bucket-region")
        if not found or found == region:
            raise
    quick_client("s3", found).head_bucket(Bucket=bucket)
    return found


def key_works(bucket: str, region: str, key) -> bool:
    """Whether a key that isn't saved yet can use this bucket."""
    try:
        quick_client("s3", region, key).head_bucket(Bucket=bucket)
        return True
    except ClientError as e:
        logger.info(f"The new key can't use {bucket}: {e}")
        return False


def list_buckets(region: str) -> Optional[List[str]]:
    """The names of the account's buckets, or None if the key may not list them."""
    try:
        return [bucket["Name"] for bucket in quick_client("s3", region).list_buckets()["Buckets"]]
    except (BotoCoreError, ClientError) as e:
        logger.info(f"Could not list the buckets: {e}")
        return None


class Steps(list):
    """What was done and checked, to show on the page."""

    def run(self, text: str, action) -> bool:
        try:
            detail = action()
            self.append({"text": text, "ok": True, "detail": detail or ""})
        except (BotoCoreError, ClientError, ValueError) as e:
            logger.warning(f"{text}: {e}")
            self.append({"text": text, "ok": False, "detail": explain(e)})
        return self[-1]["ok"]


def create_bucket(bucket: str, region: str, versioning: bool) -> Steps:
    """Create a private bucket with the storage rules. Stops if it can't be created."""
    s3 = quick_client("s3", region)
    steps = Steps()

    def create():
        check_name(bucket)
        # The first region is the one that can't be named
        where = {} if region == "us-east-1" else {"CreateBucketConfiguration": {"LocationConstraint": region}}
        s3.create_bucket(Bucket=bucket, **where)
        s3.get_waiter("bucket_exists").wait(Bucket=bucket, WaiterConfig={"Delay": 1, "MaxAttempts": 10})

    if not steps.run("Create the bucket", create):
        return steps
    steps.run("Block public access", lambda: s3.put_public_access_block(
        Bucket=bucket, PublicAccessBlockConfiguration={
            "BlockPublicAcls": True, "IgnorePublicAcls": True,
            "BlockPublicPolicy": True, "RestrictPublicBuckets": True,
        }
    ) and None)
    if versioning:
        steps.run("Keep replaced and deleted files for a while", lambda: s3.put_bucket_versioning(
            Bucket=bucket, VersioningConfiguration={"Status": "Enabled"}
        ) and None)
    steps.run("Add the storage rules", lambda: apply_storage_rules(s3, bucket))
    return steps


def check_bucket(bucket: str, region: str) -> Steps:
    """Try everything a backup needs, with a small file that is deleted again."""
    s3 = quick_client("s3", region)
    steps = Steps()
    key = f"backups/.astrocat-test-{secrets.token_hex(8)}"
    content = secrets.token_bytes(64)
    version = {}

    def upload():
        response = s3.put_object(
            Bucket=bucket, Key=key, Body=content, Tagging="archive_policy=never&backup_policy=never"
        )
        if response.get("VersionId"):
            version["VersionId"] = response["VersionId"]

    def read():
        if s3.get_object(Bucket=bucket, Key=key, **version)["Body"].read() != content:
            raise ValueError("The file came back different")

    if not steps.run("Find the bucket", lambda: s3.head_bucket(Bucket=bucket) and None):
        return steps
    if steps.run("Upload a test file", upload):
        steps.run("Read it back", read)
        steps.run("Delete it", lambda: s3.delete_object(Bucket=bucket, Key=key, **version) and None)
    steps.run("List the backups", lambda: (
        s3.list_objects_v2(Bucket=bucket, MaxKeys=1), s3.list_object_versions(Bucket=bucket, MaxKeys=1)
    ) and None)
    return steps


def has_backups(bucket: str, region: str) -> bool:
    """Whether AstroCat has already been used with this bucket."""
    try:
        return bool(quick_client("s3", region).list_objects_v2(
            Bucket=bucket, Prefix="backups/", MaxKeys=1
        ).get("KeyCount"))
    except (BotoCoreError, ClientError):
        return False


def recorded_elsewhere(session, bucket: str) -> Dict[str, int]:
    """How many backups the catalog has in other buckets, by bucket."""
    found = {}
    for table in (S3BackupArchive, S3BackupSessionNote, S3BackupProcessingSession, S3BackupProcessedFileRecord):
        for name, count in session.query(table.s3_bucket, func.count()).group_by(table.s3_bucket):
            if name and name != bucket:
                found[name] = found.get(name, 0) + count
    return found
