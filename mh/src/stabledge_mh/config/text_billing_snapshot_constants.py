"""Stable keys and version identifiers for text billing snapshots."""

TEXT_BILLING_SNAPSHOT_EXTRA_CONFIG_KEY = "billing_snapshot"
TEXT_BILLING_SNAPSHOT_VERSION = "text-billing-v2"
TEXT_BILLING_SNAPSHOT_STRATEGY_POLICY = "policy_locked"
TEXT_BILLING_SNAPSHOT_STRATEGY_LEGACY_FLAT = "legacy_flat"
TEXT_BILLING_SNAPSHOT_STRATEGY_UNPRICED = "unpriced_passthrough"
TEXT_BILLING_SNAPSHOT_PER_MILLION = "1000000"

TEXT_BILLING_SNAPSHOT_USER_AXES = (
    "input",
    "output",
    "reasoning",
    "cache_creation",
    "cache_read",
    "total",
    "cache_storage",
)
TEXT_BILLING_SNAPSHOT_COST_AXES = (
    "input",
    "output",
    "reasoning",
    "cache_creation",
    "cache_read",
    "total",
)
