# S3 Backup System for FITS Cataloger

Automated backup of FITS imaging sessions to AWS S3 with Glacier lifecycle management.

## Overview

The S3 backup system creates uncompressed tar archives of entire imaging sessions and uploads them to AWS S3. Archives are organized by year and automatically transitioned to Glacier storage for cost-effective long-term retention.

### Key Features

- **Session-based archives**: All FITS files from one imaging session in a single tar file
- **Compressed archives**: Uses `pigz` on all CPU cores if it is installed (`sudo apt install pigz`), otherwise single-core gzip, which is several times slower
- **Year-based organization**: Archives organized by year for easy management
- **Lifecycle management**: Automatic transition to Glacier Deep Archive
- **Database tracking**: Full backup status and history in SQLite
- **Verification**: Automated verification of uploaded archives
- **Progress tracking**: Visual progress bars for long operations
- **Resume capability**: Skip already-backed-up sessions

## Architecture

### Storage Structure

```
s3://bucket/
├── backups/
│   └── raw/
│       ├── 2020/
│       │   ├── SESSION_ID_1.tar
│       │   └── SESSION_ID_2.tar
│       ├── 2021/
│       ├── 2022/
│       └── ...
│   └── sessions/
│       └── 2020/
│           ├── SESSION_ID_1_notes.md
│           └── SESSION_ID_2_notes.md
```

### Archive Contents

Each session archive contains:
```
SESSION_ID.tar
└── SESSION_ID/
    ├── file1.fits
    ├── file2.fits
    └── ...
```

### Database Tables

- **s3_backup_archives**: Archive metadata and tracking
- **s3_backup_session_notes**: Session markdown file backups
- **s3_backup_log**: Operation audit log
- **s3_backup_stats**: Historical statistics

## Prerequisites

### AWS Account Setup (First-Time Users)

If you don't have an AWS account or IAM user yet, follow these steps:

#### 1. Create an AWS Account

If you don't have an AWS account:
1. Go to https://aws.amazon.com/
2. Click "Create an AWS Account"
3. Follow the registration process
4. You'll need a credit card, but S3 has a generous free tier

**AWS Free Tier**: 5 GB of S3 storage, 20,000 GET requests, and 2,000 PUT requests per month for 12 months.

For detailed instructions: https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-creating.html

#### 2. Create an IAM User (Recommended)

**Important**: Don't use your root AWS account credentials for this application. Create a dedicated IAM user.

1. **Sign in to AWS Console**: https://console.aws.amazon.com/
2. **Go to IAM**: Search for "IAM" in the AWS Console
3. **Create User**:
   - Click "Users" → "Create user"
   - Username: `fits-backup-user` (or your preferred name)
   - Select "Provide user access to the AWS Management Console" - **OPTIONAL**
   - Click "Next"

4. **Set Permissions**:
   - Choose "Attach policies directly"
   - Search for and select: **`AmazonS3FullAccess`**
   - Click "Next" → "Create user"

   **Note**: For tighter security, you can use a custom policy (see below) instead of `AmazonS3FullAccess`.

5. **Create Access Keys**:
   - Click on your newly created user
   - Go to "Security credentials" tab
   - Click "Create access key"
   - Choose "Command Line Interface (CLI)"
   - Check the confirmation box
   - Click "Create access key"
   - **IMPORTANT**: Download the CSV or copy the Access Key ID and Secret Access Key
   - You won't be able to see the Secret Access Key again!

For detailed instructions:
- Creating IAM users: https://docs.aws.amazon.com/IAM/latest/UserGuide/id_users_create.html
- Creating access keys: https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html

#### 3. Minimum Required Permissions

Instead of `AmazonS3FullAccess`, give the user access to one bucket only. **Copy permissions** in the settings on the S3 page gives you the policy for your bucket name. In IAM, open the user, choose **Add permissions → Create inline policy → JSON**, and paste it.

## Setup

### In the Web Interface (Recommended)

Open the S3 page and choose **Set Up**:

1. Choose a name and region for a new bucket, or enter the name of one you have.
2. Create an access key at AWS with the steps and permissions shown there, and enter it. AstroCat checks it with AWS before saving it.
3. Choose **Create and Connect**. This creates a private bucket with the storage rules, uploads, reads and deletes a small test file, and turns S3 backup on.

**The access key** is kept in the AWS credentials file (`~/.aws/credentials`), in a profile named `astrocat`. The page only shows the end of its ID. You can only enter a key over HTTPS or on the server itself. Without an `astrocat` profile, AstroCat uses the server's usual AWS settings, such as those from `aws configure`.

**Settings** on the same page changes when backups move to cheaper storage, how long thawed copies are kept, the temporary folder and the number of upload connections. Changes apply without a restart, but not while a backup is running.

**Changing the bucket** leaves existing backups in the old one. They still count as backed up, so they are not uploaded to the new bucket. If you connect a bucket that already has AstroCat backups, `python -m s3_backup.cli sync-database` adds them to your catalog. If your AWS user only has access to the old bucket, add a policy for the new one to that user first. **Change Bucket** gives you the policy to copy. The access key stays the same.

### Setup Script

Use the automated setup script to create and configure your S3 bucket:

```bash
# From the main project directory:
./s3_backup/setup_s3_bucket.sh

# Or from the s3_backup directory:
cd s3_backup/
./setup_s3_bucket.sh
```

**Note**: You can run the script from any directory - it will find its files correctly.

The script will:
- Check/install AWS CLI v2 if needed
- Configure AWS credentials (if not already configured)
- Create the S3 bucket with a generated name
- Apply tag-based lifecycle rules for cost optimization
- Optionally enable bucket versioning
- Generate `s3_config.json` with your bucket details
- Validate the complete setup

After running the script, skip to step 2 (Python Dependencies) below.

### Manual Setup

If you prefer manual setup or need custom configuration:

#### 1. AWS Prerequisites

1. **AWS CLI configured** with credentials:
   ```bash
   aws configure
   ```

2. **Create S3 bucket**:
   ```bash
   aws s3 mb s3://your-bucket-name --region us-west-2
   ```

3. **Apply tag-based lifecycle rules** (recommended):
   ```bash
   cd s3_backup/
   aws s3api put-bucket-lifecycle-configuration \
     --bucket your-bucket-name \
     --region us-west-2 \
     --lifecycle-configuration file://lifecycle_policy.json
   ```

   See [Lifecycle Management](#lifecycle-management) section below for details on the tag-based policy.

4. **Enable versioning** (optional):
   ```bash
   aws s3api put-bucket-versioning \
     --bucket your-bucket-name \
     --region us-west-2 \
     --versioning-configuration Status=Enabled
   ```

### 2. Python Dependencies

Add to `requirements.txt`:
```
boto3>=1.34.0
```

Install:
```bash
pip install boto3
```

### 3. Configuration

If you used the automated setup script, `s3_config.json` was already created for you. Otherwise:

1. **Initialize config** (if not using setup script):
   ```bash
   python -m s3_backup.cli init-config
   ```

2. **Edit s3_config.json**:
   ```json
   {
     "enabled": true,
     "aws_region": "us-west-2",
     "buckets": {
       "primary": "your-bucket-name"
     },
     "backup_rules": {
       "raw_lights": {
         "archive_policy": "fast",
         "backup_policy": "deep"
       },
       "final_outputs": {
         "archive_policy": "standard",
         "backup_policy": "flexible"
       }
     }
   }
   ```

   **Archive policy tags** (`archive_policy`):
   - `fast` (7 days): Raw data you won't reprocess
   - `standard` (30 days): Final products you might reference
   - `delayed` (90 days): Processing notes and logs

   **Backup policy tags** (`backup_policy`):
   - `deep`: Direct to DEEP_ARCHIVE (cheapest)
   - `flexible`: GLACIER first, then DEEP_ARCHIVE (easier retrieval)

3. **Create database tables**:
   ```bash
   # Tables are created automatically on first run
   python -m s3_backup.cli status
   ```

## Usage

### Check What Needs Backing Up

```bash
python -m s3_backup.cli list-sessions --not-backed-up
```

### Upload Sessions

**Upload a single session**:
```bash
python -m s3_backup.cli upload --session-id SESSION_ID
```

**Upload all sessions from a year**:
```bash
python -m s3_backup.cli upload --year 2024
```

**Upload limited number** (test with small batch first):
```bash
python -m s3_backup.cli upload --limit 5
```

**Upload with options**:
```bash
# Keep local archives (don't delete after upload)
python -m s3_backup.cli upload --no-cleanup

```

### Verify Backups

**Verify all archives**:
```bash
python -m s3_backup.cli verify --all
```

**Verify specific session**:
```bash
python -m s3_backup.cli verify --session-id SESSION_ID
```

### Check Status

**Overall backup status**:
```bash
python -m s3_backup.cli status
```

**List sessions**:
```bash
# All sessions
python -m s3_backup.cli list-sessions

# Specific year
python -m s3_backup.cli list-sessions --year 2024

# Only non-backed-up sessions
python -m s3_backup.cli list-sessions --not-backed-up
```

## Lifecycle Management

The s3_backup module uses **tag-based lifecycle rules** to automatically transition objects to lower-cost storage classes. This is essential for cost-effective long-term storage of FITS data.

### How It Works

1. **Files are tagged** with `archive_policy` and `backup_policy` when uploaded
2. **S3 lifecycle rules** automatically transition files based on these tags
3. **No folder structure required** - tags provide flexible, per-file control

### Tag-Based Policy

The lifecycle policy includes 6 tag-based rules covering all combinations:

| archive_policy | backup_policy | Transition Schedule |
|---------------|---------------|---------------------|
| **fast** | **deep** | 7 days → DEEP_ARCHIVE |
| **standard** | **deep** | 30 days → DEEP_ARCHIVE |
| **delayed** | **deep** | 90 days → DEEP_ARCHIVE |
| **fast** | **flexible** | 7 days → GLACIER, 97 days → DEEP_ARCHIVE |
| **standard** | **flexible** | 30 days → GLACIER, 120 days → DEEP_ARCHIVE |
| **delayed** | **flexible** | 90 days → GLACIER, 180 days → DEEP_ARCHIVE |

**Plus cleanup rules:**
- Expire old RAW file versions after 1 day (if versioning enabled)
- Expire old PROCESSED file versions after 1 day
- Replaced versions of a DATABASE file: keep the 5 newest, delete the rest after 90 days. Backups have a new name each time, so astro_cat removes old ones itself (see below)
- Abort incomplete multipart uploads after 3 days

### Database Backups

Each backup is a complete, checked copy of the database, taken safely while astro_cat is running. After a successful upload, astro_cat keeps the 10 newest backups and permanently deletes older ones. Backups less than 30 days old are never deleted. To change these limits, open **Backup retention settings** on the database card of the S3 page, or edit `s3_config.json` and restart (`keep_backups` `0` keeps everything):

```json
"backup_rules": {
  "database_files": { "keep_backups": 10, "min_age_days": 30 }
}
```

Database backups stay in S3 Standard so they can be restored without waiting.

### Processed Files

Each backup of processed files starts by checking the session folders for new, edited, moved and deleted files. You can also run this with **Validate Backups** on the S3 page or `python main.py scan processed --all-sessions`.

- **Edited** files and projects replace their copy in S3.
- **Moved or renamed** files keep their copy and aren't uploaded again.
- **Deleted** files stay in S3. The S3 page lists them, with a button to delete each one.
- If a session folder is missing, or all of its files are, that session is left alone.

PixInsight projects (`.pxiproject` folders, or a `.xosm` file with its `.data` folder) are uploaded as one tar.

### Validating Backups

**Validate Backups** on the S3 page checks that:

- every backup on record is in S3, with the right size
- nothing in S3 is missing from the records
- notes in S3 match your local notes
- every cataloged FITS file is on disk
- raw sessions haven't changed since they were backed up
- the catalog of processed files is up to date
- the newest database backup opens and is current (this downloads it)

It never uploads or deletes backups. If a raw session has changed, **Back up again** replaces its archive in S3. Check the number of files first: if the session has fewer than before, the old archive may be the only copy of the others.

**Ignore** hides a changed session from the results until its files change again. Ignored sessions are still listed under **ignored**, where you can undo it.

Archives are not opened, because files in Deep Archive have to be restored first.

Tick **Save log** to keep the results as a text file in `Validation_Logs`, next to your image library. Saved logs are listed on the page, where you can also delete them. They are not deleted automatically.

### Backup Health

The **Backup Health** card on the S3 page runs these quick checks each time the page loads:

- the S3 bucket is reachable
- no backups are recorded in another bucket
- the bucket has the lifecycle rules that move backups to cheaper storage and remove interrupted uploads (needs the `s3:GetLifecycleConfiguration` permission). **Add rules** adds them
- raw, intermediate and final files are backed up. It looks in the processing session folders, so new files show up before they are cataloged. Raw sessions you ignored in the validation results don't count. Use **Don't warn** if you don't back up intermediate files
- the temporary folder has room for the largest session
- no temporary files are left from interrupted backups
- `pigz` is installed, for faster compression
- the backups were validated in the last 90 days, with nothing left to review

### Customizing Lifecycle Policy

Use the generator script to create custom policies:

```bash
cd s3_backup/

# View defaults
python generate_lifecycle_policy.py --show-defaults

# Generate custom policy
python generate_lifecycle_policy.py \
  --fast-days 14 \
  --standard-days 60 \
  --delayed-days 120 \
  --flexible-to-deep-days 180 \
  -o my_custom_policy.json

# Apply to bucket
aws s3api put-bucket-lifecycle-configuration \
  --bucket your-bucket-name \
  --region us-west-2 \
  --lifecycle-configuration file://my_custom_policy.json
```

See `LIFECYCLE_POLICY.md` for complete documentation.

### Manual Lifecycle Configuration

The default tag-based policy is in `lifecycle_policy.json`:

```bash
# Apply the included lifecycle policy
cd s3_backup/
aws s3api put-bucket-lifecycle-configuration \
  --bucket your-bucket-name \
  --region us-west-2 \
  --lifecycle-configuration file://lifecycle_policy.json

# View current lifecycle rules
aws s3api get-bucket-lifecycle-configuration \
  --bucket your-bucket-name \
  --region us-west-2
```

### Lifecycle Policy Example

The `lifecycle_policy.json` uses S3 object tags for flexible archival (abbreviated example):

```json
{
  "Rules": [
    {
      "ID": "Archive - Fast/Deep",
      "Filter": {
        "And": {
          "Tags": [
            {"Key": "archive_policy", "Value": "fast"},
            {"Key": "backup_policy", "Value": "deep"}
          ]
        }
      },
      "Status": "Enabled",
      "Transitions": [
        {"Days": 7, "StorageClass": "DEEP_ARCHIVE"}
      ],
      "NoncurrentVersionTransitions": [
        {"NoncurrentDays": 7, "StorageClass": "DEEP_ARCHIVE"}
      ]
    },
    {
      "ID": "Archive - Standard/Flexible",
      "Filter": {
        "And": {
          "Tags": [
            {"Key": "archive_policy", "Value": "standard"},
            {"Key": "backup_policy", "Value": "flexible"}
          ]
        }
      },
      "Status": "Enabled",
      "Transitions": [
        {"Days": 30, "StorageClass": "GLACIER"},
        {"Days": 120, "StorageClass": "DEEP_ARCHIVE"}
      ]
    },
    {
      "ID": "Expire non-current versions for RAW",
      "Filter": {"Prefix": "backups/raw/"},
      "Status": "Enabled",
      "NoncurrentVersionExpiration": {"NoncurrentDays": 1}
    }
  ]
}
```

See `lifecycle_policy.json` for the complete policy with all 10 rules.

### Storage Classes & Costs

The S3 page shows the yearly cost of your backups, using AWS's public price list for your region. Prices are downloaded weekly, without using your AWS account. If that fails, the last downloaded prices are used, then the ones in `s3_config.json`. New uploads are priced at the storage class they will move to.

The same prices are used to estimate the cost of a restore. To verify them, use the links to AWS's pricing page and price lists under the storage summary.

To use your own prices, click **Edit prices** under the storage summary. This sets `price_source` to `manual` and fills in `storage_cost_per_gb_per_month` in `s3_config.json`, which you can also edit by hand (restart afterwards).

The prices below are for us-east-1 and vary by region.

| Storage Class | Cost/GB/Month | Retrieval Time | Use Case |
|--------------|---------------|----------------|----------|
| STANDARD | $0.023 | Instant | Initial upload |
| GLACIER_FLEXIBLE | $0.0036 | 3-5 hours | Processing sessions |
| DEEP_ARCHIVE | $0.00099 | 12 hours | Raw data long-term |

## Web Interface

Launch the S3 backup web interface:

```bash
python -m s3_backup.run_web
```

By default, it runs on `http://127.0.0.1:8083`. When running through the main AstroCat app, access it via the `/s3-backup` proxy route.

While a backup runs, the page shows how many items are finished, any failures and a rough time left. It also shows the amount uploaded, the upload speed, and the session and file it is working on. Backups of processed files show the total to upload. The backup runs on the server, so you can close the page and come back. **Stop** ends it early: finished uploads are kept, the one in progress is discarded, and the next backup continues with the rest. Restarting the server also stops it. Parts of an upload interrupted that way are removed from S3 by the bucket's lifecycle rule after 3 days.

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `ASTROCAT_BIND_HOST` | `127.0.0.1` | Bind address for the web server |
| `ASTROCAT_S3_BACKUP_PORT` | `8083` | Port for the web server |

**Example - Custom port:**
```bash
ASTROCAT_S3_BACKUP_PORT=9083 python -m s3_backup.run_web
```

When running behind a reverse proxy (Apache/nginx), the S3 backup interface is automatically accessible at `/s3-backup` through the main AstroCat app on port 8000.

## Recommended Workflow

### Initial Backup

1. **See what needs backing up**:
   ```bash
   python -m s3_backup.cli list-sessions --not-backed-up
   ```

2. **Test with small batch**:
   ```bash
   python -m s3_backup.cli upload --limit 5 --year 2024
   ```

3. **Verify test uploads**:
   ```bash
   python -m s3_backup.cli verify --all
   python -m s3_backup.cli status
   ```

4. **Upload by year** (oldest first):
   ```bash
   # Upload year by year during off-hours
   python -m s3_backup.cli upload --year 2020  # overnight
   python -m s3_backup.cli upload --year 2021  # next night
   # etc.
   ```

5. **Verify everything**:
   ```bash
   python -m s3_backup.cli verify --all
   ```

### Ongoing Maintenance

After migration of new sessions:
```bash
# Upload new sessions
python -m s3_backup.cli upload

# Or set up cron job (weekly):
0 2 * * 0 cd /path/to/fits_cataloger && python -m s3_backup.cli upload
```

## Using main.py

Processed files (`intermediate` and `final`) are backed up from the main CLI:

```bash
python main.py backup processed --all-sessions
python main.py verify processed --processing-session <id>
```

## Troubleshooting

### Error: "Bucket not found"

- Verify bucket name in `s3_config.json`
- Check AWS region matches
- Verify AWS CLI credentials: `aws s3 ls`

### Error: "Access denied"

Your IAM user needs proper S3 permissions. Common causes:

1. **Missing IAM permissions**: Your IAM user needs S3 access
   - See [Minimum Required Permissions](#3-minimum-required-permissions) in the Prerequisites section
   - Quick fix: Attach `AmazonS3FullAccess` policy to your IAM user

2. **Wrong bucket name**: Verify the bucket name in `s3_config.json` matches your actual bucket

3. **Bucket in different region**: Ensure the region in `s3_config.json` matches where your bucket was created

To test your credentials:
```bash
# List all your buckets
aws s3 ls

# Try accessing your specific bucket
aws s3 ls s3://your-bucket-name
```

If you see "Access Denied" even for `aws s3 ls`, your IAM user lacks S3 permissions. See the [AWS Account Setup](#aws-account-setup-first-time-users) section.

### Slow uploads

- Change **Upload connections** in the settings on the S3 page
- Consider uploading during off-peak hours
- Use `--limit` to upload in batches

### Archive verification failed

- Re-run verification: `python -m s3_backup.cli verify --session-id SESSION_ID`
- Check S3 console to verify object exists
- Verify ETag in database matches S3

## Cost Estimation

### Storage Costs (Example: 827 GB library - uncompressed)

**Initial (STANDARD storage)**:
- 827 GB @ $0.023/GB/month = ~$19/month

**After lifecycle transitions (Deep Archive)**:
- 827 GB @ $0.00099/GB/month = ~$0.82/month (~$9.75/year)

**Data transfer**:
- Upload: FREE
- Download: $0.09/GB after first 100GB/month

### Total First Year Cost Estimate

- Month 1: $19 (STANDARD)
- Transition to Deep Archive: immediate (with lifecycle rule)
- Months 2-12: ~$0.82/month = ~$9
- **Total: ~$28 for first year**
- **Years 2+: ~$10/year**

*Note: Uncompressed archives are ~$1.50/year more than compressed, but save significant time during archiving.*

## Restoring from Backup

Use **Restore** on the S3 page, or `python -m s3_backup.cli restore`. Your AWS user needs the `s3:RestoreObject` permission (see the policy above).

1. **Find** what you need by session ID, object, camera or date.
2. **Thaw** it, if it is in Glacier or Deep Archive. You see the cost first. From Deep Archive, Bulk takes up to 48 hours and Standard up to 12. Thawed copies stay available for 7 days (`default_days` in `s3_config.json`).
3. **Download** it. With **Download when ready** (the default), astro_cat checks every hour and downloads it for you, also after a restart. If the network is down or the disk is full, it keeps trying. The S3 page shows the state of each restore. Files are checked for damage and unpacked into `restore_folder`.
4. **Put back** (optional) copies files that are missing from your library to where the catalog has them.

```bash
python -m s3_backup.cli restore list M13
python -m s3_backup.cli restore thaw 20210317_4B647307 --kind raw
python -m s3_backup.cli restore download 20210317_4B647307
python -m s3_backup.cli restore put-back 20210317_4B647307
python -m s3_backup.cli restore remove 20210317_4B647307
```

- Nothing is ever overwritten.
- Raw frames are matched to the catalog by file name and capture time. Any that don't match stay in the restore folder, and are listed.
- A raw session is one archive, so to get one frame back you restore the whole session.
- Database backups are only downloaded. To use one, stop astro_cat, rename the current database (and any `-wal` and `-shm` files beside it), and copy the backup into its place.
- **Browse files** opens a download in the file browser, where you can save single files to your computer. The address shown there also works in Windows Explorer. It is read-only.
- Downloads stay in the restore folder until you click **Remove**. This doesn't change S3 or your library.
- If you lost the database, listing and downloading still work. Restore the database first, so that files can be put back.

## Future Enhancements

- [ ] Web interface for backup management
- [ ] Processing session backups
- [ ] Final output selective backups
- [ ] Backup verification scheduling
- [ ] Email notifications
- [ ] Cost tracking dashboard
- [ ] Automated backup after migration
- [ ] Multi-region replication

## Support

For issues or questions:
1. Check logs: `fits_cataloger.log`
2. Verify configuration: `s3_config.json`
3. Test AWS access: `aws s3 ls s3://your-bucket-name/`
4. Review S3 backup logs in database: `s3_backup_log` table