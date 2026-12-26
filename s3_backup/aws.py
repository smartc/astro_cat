"""The AWS connection: which access key is used, and clients made with it.

A key entered on the S3 page is kept in the standard AWS credentials file, in a
profile of its own. Without one, the computer's usual AWS settings are used.
"""

import configparser
import os
import re
import tempfile
from pathlib import Path
from typing import Optional, Tuple

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import (
    BotoCoreError, ClientError, ConnectionError as AwsConnectionError, HTTPClientError, NoCredentialsError
)

PROFILE = "astrocat"

ERRORS = {
    "InvalidAccessKeyId": "AWS doesn't know this access key",
    "InvalidClientTokenId": "AWS doesn't know this access key, or it is turned off",
    "SignatureDoesNotMatch": "The secret access key is wrong",
    "RequestTimeTooSkewed": "This server's clock is wrong, so AWS refuses its requests",
    "404": "The bucket doesn't exist",
    "NoSuchBucket": "The bucket doesn't exist",
    "403": "The access key isn't allowed to use this bucket, or the bucket belongs to someone else",
    "BucketAlreadyExists": "Someone else already uses this name. Bucket names are shared by everyone on AWS",
    "BucketAlreadyOwnedByYou": "You already have a bucket with this name. Choose \"Use an existing bucket\"",
    "IllegalLocationConstraintException": "Your AWS account can't use this region yet. Turn it on in the AWS console, "
                                          "or choose another",
    "InvalidLocationConstraint": "This region can't be used. Choose another",
    "TooManyBuckets": "Your AWS account has reached its limit of buckets",
}


def explain(error: Exception) -> str:
    """What went wrong with a request to AWS, in plain words."""
    if isinstance(error, ClientError):
        code = error.response["Error"].get("Code", "")
        if code in ERRORS:
            return ERRORS[code]
        if code in ("AccessDenied", "AccessDeniedException"):
            return f"The access key doesn't have the permission for this ({error.operation_name})"
        return f"{error.response['Error'].get('Message') or code} ({error.operation_name})"
    if isinstance(error, NoCredentialsError):
        return "There is no access key yet"
    if isinstance(error, (AwsConnectionError, HTTPClientError)):
        return "Can't reach AWS. Check the server's internet connection"
    return str(error)


def client(service: str, region: str, key: Optional[Tuple[str, str]] = None, **options):
    """A client with the given (id, secret), or with the key in use.

    Reads the credentials file each time, so a new key works without a restart.
    """
    if key:
        session = boto3.Session(aws_access_key_id=key[0], aws_secret_access_key=key[1])
    else:
        session = boto3.Session(profile_name=PROFILE if _own_key_id() else None)
    return session.client(service, config=BotoConfig(region_name=region, **options))


def quick_client(service: str, region: str, key: Optional[Tuple[str, str]] = None):
    """A client that gives up quickly, so the page isn't kept waiting."""
    return client(service, region, key, connect_timeout=5, read_timeout=10, retries={"max_attempts": 1})


# ---- The access key ----

def credentials_path() -> Path:
    return Path(os.environ.get("AWS_SHARED_CREDENTIALS_FILE") or "~/.aws/credentials").expanduser()


def _own_key_id() -> Optional[str]:
    parser = configparser.RawConfigParser()
    try:
        parser.read(credentials_path())
        return parser.get(PROFILE, "aws_access_key_id", fallback=None)
    except (OSError, configparser.Error):
        return None


def key_in_use() -> Optional[dict]:
    """Where the key comes from and the end of its ID, or None if there is none."""
    own = _own_key_id()
    if own:
        return {"own": True, "ends_with": own[-4:]}
    try:
        credentials = boto3.Session().get_credentials()
    except BotoCoreError:
        return None
    return {"own": False, "ends_with": credentials.access_key[-4:]} if credentials else None


def check_key(key_id: str, secret: str) -> dict:
    """Ask AWS whose key this is. Raises ValueError if it doesn't look like one."""
    if re.fullmatch(r"ASIA[A-Z0-9]+", key_id):
        raise ValueError("This is a temporary key, which stops working within hours. Create an access key for an IAM user")
    if not re.fullmatch(r"AKIA[A-Z0-9]{12,}", key_id):
        raise ValueError("The access key ID should start with AKIA, and have only capital letters and digits")
    if not re.fullmatch(r"[A-Za-z0-9/+=]{40}", secret):
        raise ValueError("The secret access key should be 40 characters long")
    # Works without any permissions. Every account has this region
    identity = quick_client("sts", "us-east-1", (key_id, secret)).get_caller_identity()
    user = identity["Arn"].split(":", 5)[-1]
    return {"account": identity["Account"], "user": user.split("/")[-1], "root": user == "root"}


def save_key(key_id: str, secret: str):
    """Keep a key for AstroCat only. Other profiles in the file stay as they are."""
    _write_credentials(f"[{PROFILE}]\naws_access_key_id = {key_id}\naws_secret_access_key = {secret}\n")


def remove_key():
    """Forget AstroCat's own key, and go back to the computer's usual AWS settings."""
    _write_credentials("")


def _write_credentials(own_profile: str):
    path = credentials_path()
    if path.is_symlink():
        path = path.resolve()
    others = []
    in_own_profile = False
    if path.exists():
        for line in path.read_text().splitlines():
            header = re.match(r"\s*\[([^\]]+)\]", line)
            if header:
                in_own_profile = header[1].strip() == PROFILE
            # Comments can belong to the next profile
            if not in_own_profile or line.lstrip().startswith(("#", ";")):
                others.append(line)
    text = "\n".join(others).rstrip()
    text = f"{text}\n\n{own_profile}" if text and own_profile else f"{text}\n" if text else own_profile

    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Only readable by this user. Replaced in one step, so a crash can't leave half a file
    descriptor, temp_path = tempfile.mkstemp(dir=path.parent, prefix=".credentials-")
    try:
        with os.fdopen(descriptor, "w") as f:
            f.write(text)
        os.replace(temp_path, path)
    except BaseException:
        Path(temp_path).unlink(missing_ok=True)
        raise
