"""S3 storage and retrieval prices from AWS's public price list.

The price list needs no account or credentials, and the only thing sent is the
region in the address. Prices are saved to a file and refreshed weekly.
"""

import json
import logging
import re
import time
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import Dict, Optional, Tuple

logger = logging.getLogger(__name__)

PRICE_LIST_URL = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/{service}/current/{region}/index.json"
PRICING_PAGE_URL = "https://aws.amazon.com/s3/pricing/"
CACHE_FILE = Path("aws_prices_cache.json")
MAX_AGE = timedelta(days=7)
RETRY_SECONDS = 3600
TIMEOUT_SECONDS = 15

# Usage type, and operation if it matters, of each price in the price list.
# Storage prices are named as S3 names the storage class.
USAGE_TYPES = {
    "AmazonS3": {
        "STANDARD": ("TimedStorage-ByteHrs", None),
        "STANDARD_IA": ("TimedStorage-SIA-ByteHrs", None),
        "GLACIER_IR": ("TimedStorage-GIR-ByteHrs", None),
        "GLACIER": ("TimedStorage-GlacierByteHrs", None),
        "THAW_GLACIER_STANDARD": ("Standard-Retrieval-Bytes", "RestoreObject"),
    },
    "AmazonS3GlacierDeepArchive": {
        "DEEP_ARCHIVE": ("TimedStorage-GDA-ByteHrs", None),
        "THAW_DEEP_ARCHIVE_BULK": ("Bulk-Retrieval-Bytes", "DeepArchiveRestoreObject"),
        "THAW_DEEP_ARCHIVE_STANDARD": ("Standard-Retrieval-Bytes", "DeepArchiveRestoreObject"),
    },
    "AWSDataTransfer": {
        "DOWNLOAD": ("DataTransfer-Out-Bytes", None),
    },
}

# USD per GB in us-east-1, if there are no other prices. Storage is per month
DEFAULT_RATES = {
    "STANDARD": 0.023,
    "STANDARD_IA": 0.0125,
    "GLACIER_IR": 0.004,
    "GLACIER": 0.0036,
    "DEEP_ARCHIVE": 0.00099,
    "THAW_GLACIER_STANDARD": 0.01,
    "THAW_DEEP_ARCHIVE_BULK": 0.0025,
    "THAW_DEEP_ARCHIVE_STANDARD": 0.02,
    "DOWNLOAD": 0.09,
}

# Where prices are in s3_config.json, under cost_tracking, if not by their own name in the storage prices
CONFIG_PLACES = {
    "GLACIER": ("storage_cost_per_gb_per_month", "GLACIER_FLEXIBLE"),
    "THAW_GLACIER_STANDARD": ("retrieval_cost_per_gb", "GLACIER_FLEXIBLE_STANDARD"),
    "THAW_DEEP_ARCHIVE_BULK": ("retrieval_cost_per_gb", "DEEP_ARCHIVE_BULK"),
    "THAW_DEEP_ARCHIVE_STANDARD": ("retrieval_cost_per_gb", "DEEP_ARCHIVE_STANDARD"),
    "DOWNLOAD": ("data_transfer_cost_per_gb", "download"),
}

_last_failure: Optional[float] = None


def _fetch_rates(region: str) -> Dict[str, float]:
    """Download the prices for a region, in USD per GB."""
    rates = {}
    for service, usage_types in USAGE_TYPES.items():
        url = PRICE_LIST_URL.format(service=service, region=region)
        with urllib.request.urlopen(url, timeout=TIMEOUT_SECONDS) as response:
            price_list = json.load(response)

        for name, (usage_type, operation) in usage_types.items():
            # All regions but us-east-1 have a prefix, such as CAN2-
            pattern = re.compile(rf"(?:[A-Z0-9]+-)?{usage_type}")
            for sku, product in price_list["products"].items():
                attributes = product["attributes"]
                if not pattern.fullmatch(attributes.get("usagetype", "")):
                    continue
                if operation and attributes.get("operation") != operation:
                    continue
                tiers = [
                    tier for term in price_list["terms"]["OnDemand"][sku].values()
                    for tier in term["priceDimensions"].values()
                ]
                # The first tier covers up to 50 TB
                first = min(tiers, key=lambda tier: float(tier["beginRange"]))
                rates[name] = float(first["pricePerUnit"]["USD"])

        missing = [c for c in usage_types if not rates.get(c)]
        if missing:
            raise ValueError(f"No price for {', '.join(missing)} in {region}")
    return rates


def price_sources(region: str) -> dict:
    """Where to verify AWS's prices for a region.

    Links to the CSV version of the price lists, because it opens in a
    spreadsheet. It has the same prices as the JSON version read here.
    """
    return {
        "page": PRICING_PAGE_URL,
        "lists": {
            service: PRICE_LIST_URL.format(service=service, region=region).replace(".json", ".csv")
            for service in USAGE_TYPES
        },
        "usage_types": {
            name: usage_type for items in USAGE_TYPES.values() for name, (usage_type, _) in items.items()
        },
    }


def _load_saved(region: str) -> Optional[dict]:
    try:
        saved = json.loads(CACHE_FILE.read_text())
        if saved["region"] == region and saved["rates"].keys() >= DEFAULT_RATES.keys():
            datetime.fromisoformat(saved["checked_at"])
            return saved
    except FileNotFoundError:
        pass
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        logger.warning(f"Ignoring the saved AWS prices: {e}")
    return None


def configured_rates(s3_config) -> Dict[str, float]:
    """The prices in s3_config.json, by the names in DEFAULT_RATES."""
    costs = s3_config.config.get("cost_tracking", {})
    rates = {}
    for name, default in DEFAULT_RATES.items():
        section, key = _config_place(name)
        rates[name] = costs.get(section, {}).get(key, default)
    return rates


def _config_place(name: str) -> Tuple[str, str]:
    return CONFIG_PLACES.get(name, ("storage_cost_per_gb_per_month", name))


def uses_own_prices(s3_config) -> bool:
    """Whether to use the prices in s3_config.json instead of AWS's."""
    return s3_config.config.get("cost_tracking", {}).get("price_source") == "manual"


def save_own_prices(s3_config, own_prices: bool, rates: Optional[Dict[str, float]] = None):
    """Choose between AWS's prices and your own, and save your own if given."""
    config = json.loads(s3_config.config_path.read_text())
    for target in (config, s3_config.config):
        costs = target.setdefault("cost_tracking", {})
        costs["price_source"] = "manual" if own_prices else "aws"
        for name, rate in (rates or {}).items():
            section, key = _config_place(name)
            costs.setdefault(section, {})[key] = rate

    # In one step, so a crash can't leave half a file
    temp_path = s3_config.config_path.with_suffix(".tmp")
    temp_path.write_text(json.dumps(config, indent=2))
    temp_path.replace(s3_config.config_path)


def get_aws_prices(region: str, refresh: bool = False) -> Optional[dict]:
    """AWS's prices for a region, or the last ones saved. None without either.

    Args:
        region: AWS region
        refresh: Download them again even if the saved ones are recent

    Returns:
        Dict with region, rates, checked_at, and outdated if they are due a
        refresh that failed
    """
    global _last_failure
    saved = _load_saved(region)
    recent = bool(saved) and datetime.now() - datetime.fromisoformat(saved["checked_at"]) < MAX_AGE
    just_failed = _last_failure is not None and time.monotonic() - _last_failure < RETRY_SECONDS

    if refresh or not (recent or just_failed):
        try:
            saved = {"region": region, "rates": _fetch_rates(region), "checked_at": datetime.now().isoformat()}
            recent = True
            _last_failure = None
            logger.info(f"Updated AWS storage prices for {region}")
        except Exception as e:
            _last_failure = time.monotonic()
            logger.warning(f"Could not get AWS prices for {region}: {e}")
        else:
            try:
                CACHE_FILE.write_text(json.dumps(saved))
            except OSError as e:
                logger.warning(f"Could not save the AWS prices: {e}")

    return {**saved, "outdated": not recent} if saved else None


def get_storage_prices(s3_config) -> dict:
    """The prices to use, in USD per GB, and per month for storage.

    Uses AWS's prices, or the ones in s3_config.json if the user chose those
    or AWS's are not available.

    Returns:
        Dict with rates by the names in DEFAULT_RATES, region, source ('aws', 'manual'
        or 'config' if AWS's are not available), checked_at and outdated
    """
    own_prices = uses_own_prices(s3_config)
    if not own_prices:
        prices = get_aws_prices(s3_config.region)
        if prices:
            return {**prices, "source": "aws"}

    return {
        "region": s3_config.region,
        "rates": configured_rates(s3_config),
        "checked_at": None,
        "source": "manual" if own_prices else "config",
        "outdated": False,
    }


def annual_cost(sizes: Dict[str, int], rates: Dict[str, float], long_term_class: str) -> float:
    """Yearly cost of storing files, given their bytes by current storage class.

    New uploads start in Standard and move to a cheaper class within days or
    weeks, so they are priced at the class they will be kept in.
    """
    long_term_rate = rates[long_term_class]
    return sum(
        size / 1024**3 * min(rates.get(storage_class, long_term_rate), long_term_rate) * 12
        for storage_class, size in sizes.items()
    )
