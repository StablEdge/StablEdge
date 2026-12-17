"""Canonical key names for the LLM text pricing calculator.

Centralises every literal string the calculator reads from
``PricingRecord.extra_config`` or from override mappings such as
``input_token_tiers`` entries and ``billing_variants`` entries. Keeping
these names in one module is what lets the calculator stay free of
magic values and lets tests/audit code assert against the same source
of truth.

Two distinct purposes are encoded:

* ``EFFECTIVE_PRICE_KEY_*`` – internal price-axis identifiers the
  calculator uses to thread base prices through tier / variant
  overrides into the final breakdown.
* ``EXTRA_CONFIG_*_KEY_ALIASES`` – tuples of accepted ``extra_config``
  / override mapping keys ordered from current canonical name to
  historical aliases. The first present, parseable value wins.
"""

from __future__ import annotations

# Effective-price axis identifiers used inside the calculator.
# These never appear on the wire; they only key the in-process
# ``effective_prices`` dict.
EFFECTIVE_PRICE_KEY_INPUT = "input"
EFFECTIVE_PRICE_KEY_OUTPUT = "output"
EFFECTIVE_PRICE_KEY_THOUGHTS = "thoughts"
EFFECTIVE_PRICE_KEY_CACHE_CREATION = "cache_creation"
# The 1h-duration part of the cache write. Absent price falls back
# to the cache-write price (see ``text_pricing_cache_ttl``).
EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H = "cache_creation_1h"
EFFECTIVE_PRICE_KEY_CACHE_READ = "cache_read"
EFFECTIVE_PRICE_KEY_CACHE_STORAGE = "cache_storage"
EFFECTIVE_PRICE_KEY_TOTAL = "total"

# Canonical pricing column / extra_config key names. The first entry
# is the canonical form persisted in either the SQL column or the
# tier/variant override mapping; later entries are historical aliases
# the calculator still accepts to keep older configurations working.
INPUT_PRICE_KEY_ALIASES: tuple[str, ...] = (
    "price_per_million_input_tokens",
    "input_price_per_million_tokens",
)
OUTPUT_PRICE_KEY_ALIASES: tuple[str, ...] = (
    "price_per_million_output_tokens",
    "output_price_per_million_tokens",
)
THOUGHTS_PRICE_KEY_ALIASES: tuple[str, ...] = (
    "price_per_million_thoughts_tokens",
    "thoughts_price_per_million_tokens",
)
CACHE_CREATION_PRICE_KEY_ALIASES: tuple[str, ...] = (
    "price_per_million_cache_creation_input_tokens",
    "cache_creation_price_per_million_tokens",
    "cache_write_price_per_million_tokens",
)
CACHE_CREATION_1H_PRICE_KEY_ALIASES: tuple[str, ...] = (
    "price_per_million_cache_creation_1h_input_tokens",
)
CACHE_READ_PRICE_KEY_ALIASES: tuple[str, ...] = (
    "price_per_million_cache_read_input_tokens",
    "cache_read_price_per_million_tokens",
    "cached_input_price_per_million_tokens",
)
CACHE_STORAGE_PRICE_KEY_ALIASES: tuple[str, ...] = (
    "price_per_million_cache_storage_token_hours",
    "cache_storage_price_per_million_token_hours",
)

# Advanced pricing rule keys retained inside ``extra_config``.
EXTRA_CONFIG_INPUT_TOKEN_TIERS_KEY = "input_token_tiers"
EXTRA_CONFIG_BILLING_VARIANTS_KEY = "billing_variants"

# Per-tier shape keys.
TIER_MIN_INPUT_TOKENS_KEY = "min_input_tokens"
TIER_MAX_INPUT_TOKENS_KEY = "max_input_tokens"

# Usage mapping keys.
USAGE_INPUT_INCLUDES_CACHE_KEY = "input_tokens_include_cache"
USAGE_BILLING_VARIANT_KEY = "billing_variant"
USAGE_MODE_KEY = "mode"

# ---------------------------------------------------------------------------
# Dual-ledger user-side keys
# ---------------------------------------------------------------------------
# These are the canonical JSON keys exposed on both the persistence
# layer (``llm_text_usage.user_usage`` JSONB) and the public API
# (``pricing.user_usage`` in the ``/v1/messages`` response). Keeping the
# spelling identical lets external services round-trip the user-side
# token figures from response → database without any field-name
# translation, and centralising the literals here keeps the calculator,
# repository, and response projection in lockstep without magic
# strings scattered across modules.
USER_USAGE_KEY_INPUT_TOKENS = "input_tokens"
USER_USAGE_KEY_OUTPUT_TOKENS = "output_tokens"
USER_USAGE_KEY_REASONING_TOKENS = "reasoning_tokens"
USER_USAGE_KEY_CACHE_CREATION_INPUT_TOKENS = "cache_creation_input_tokens"
USER_USAGE_KEY_CACHE_READ_INPUT_TOKENS = "cache_read_input_tokens"
# 1h part of ``cache_creation_input_tokens``; only emitted when > 0,
# so it is deliberately outside ``USER_USAGE_KEYS`` (always-present axes).
USER_USAGE_KEY_CACHE_CREATION_1H_INPUT_TOKENS = "cache_creation_1h_input_tokens"
USER_USAGE_KEYS: tuple[str, ...] = (
    USER_USAGE_KEY_INPUT_TOKENS,
    USER_USAGE_KEY_OUTPUT_TOKENS,
    USER_USAGE_KEY_REASONING_TOKENS,
    USER_USAGE_KEY_CACHE_CREATION_INPUT_TOKENS,
    USER_USAGE_KEY_CACHE_READ_INPUT_TOKENS,
)

# ---------------------------------------------------------------------------
# Cost-side ``model_config.cost_token_pricing`` JSONB keys
# ---------------------------------------------------------------------------
# The cost-side rate sheet lives on ``model_config.cost_token_pricing``
# under a fixed shape (header + ``prices`` subtree). The 5 inner price
# keys mirror the user-side ledger axes 1:1; sharing the constant set
# would conflate two distinct contracts (one is the cost JSONB, the
# other is the response/usage projection) so we keep the spellings
# explicit even though the strings happen to be identical today.
COST_PRICING_HEADER_CURRENCY_KEY = "currency"
COST_PRICING_HEADER_UNIT_KEY = "unit"
COST_PRICING_PRICES_SUBTREE_KEY = "prices"
COST_PRICING_PRICE_KEY_INPUT_TOKENS = "input_tokens"
COST_PRICING_PRICE_KEY_OUTPUT_TOKENS = "output_tokens"
COST_PRICING_PRICE_KEY_REASONING_TOKENS = "reasoning_tokens"
COST_PRICING_PRICE_KEY_CACHE_CREATION_INPUT_TOKENS = "cache_creation_input_tokens"
COST_PRICING_PRICE_KEY_CACHE_READ_INPUT_TOKENS = "cache_read_input_tokens"
COST_PRICING_PRICE_KEY_TOTAL_TOKENS = "total_tokens"
# Optional; missing means 1h writes cost the cache-write price.
COST_PRICING_PRICE_KEY_CACHE_CREATION_1H_INPUT_TOKENS = "cache_creation_1h_input_tokens"
COST_PRICING_PRICE_KEYS: tuple[str, ...] = (
    COST_PRICING_PRICE_KEY_INPUT_TOKENS,
    COST_PRICING_PRICE_KEY_OUTPUT_TOKENS,
    COST_PRICING_PRICE_KEY_REASONING_TOKENS,
    COST_PRICING_PRICE_KEY_CACHE_CREATION_INPUT_TOKENS,
    COST_PRICING_PRICE_KEY_CACHE_READ_INPUT_TOKENS,
)

# ---------------------------------------------------------------------------
# Response-projection keys for ``/v1/messages.pricing``
# ---------------------------------------------------------------------------
# Centralising these makes the response projection assertable in tests
# without ad-hoc string literals, and lets us evolve the wire shape
# (e.g. add a ``billing_strategy`` block) without grepping the codebase
# for casual ``"amount"`` usage. These intentionally do NOT alias the
# existing breakdown structure (legacy field names stay verbatim).
PRICING_RESPONSE_KEY_PRICING_UUID = "pricing_uuid"
PRICING_RESPONSE_KEY_CURRENCY = "currency"
PRICING_RESPONSE_KEY_AMOUNT = "amount"
PRICING_RESPONSE_KEY_USER_USAGE = "user_usage"
PRICING_RESPONSE_KEY_BREAKDOWN = "breakdown"
PRICING_RESPONSE_KEY_BILLING_STRATEGY = "billing_strategy"

# Keys inside the ``billing_strategy`` sub-object on the response /
# snapshot. Stable for downstream auditors so they can re-derive
# ``billable = pre_strategy × strategy_scalar`` without re-running the
# calculator.
BILLING_STRATEGY_KEY_TOKENS_MULTIPLIER = "tokens_multiplier"
BILLING_STRATEGY_KEY_TOKENS_PRICE_ADJUSTMENT_PERCENT = "tokens_price_adjustment_percent"
BILLING_STRATEGY_KEY_STRATEGY_SCALAR = "strategy_scalar"

# SSE event type emitted after the stream completes, carrying the full
# pricing object (amount + user_usage + breakdown).  Downstream
# services (e.g. CAB) key on this literal to extract billing data.
STREAM_EVENT_TYPE_PRICING = "pricing"


__all__ = [
    "EFFECTIVE_PRICE_KEY_INPUT",
    "EFFECTIVE_PRICE_KEY_OUTPUT",
    "EFFECTIVE_PRICE_KEY_THOUGHTS",
    "EFFECTIVE_PRICE_KEY_CACHE_CREATION",
    "EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H",
    "EFFECTIVE_PRICE_KEY_CACHE_READ",
    "EFFECTIVE_PRICE_KEY_CACHE_STORAGE",
    "EFFECTIVE_PRICE_KEY_TOTAL",
    "INPUT_PRICE_KEY_ALIASES",
    "OUTPUT_PRICE_KEY_ALIASES",
    "THOUGHTS_PRICE_KEY_ALIASES",
    "CACHE_CREATION_PRICE_KEY_ALIASES",
    "CACHE_CREATION_1H_PRICE_KEY_ALIASES",
    "CACHE_READ_PRICE_KEY_ALIASES",
    "CACHE_STORAGE_PRICE_KEY_ALIASES",
    "EXTRA_CONFIG_INPUT_TOKEN_TIERS_KEY",
    "EXTRA_CONFIG_BILLING_VARIANTS_KEY",
    "TIER_MIN_INPUT_TOKENS_KEY",
    "TIER_MAX_INPUT_TOKENS_KEY",
    "USAGE_INPUT_INCLUDES_CACHE_KEY",
    "USAGE_BILLING_VARIANT_KEY",
    "USAGE_MODE_KEY",
    "USER_USAGE_KEY_INPUT_TOKENS",
    "USER_USAGE_KEY_OUTPUT_TOKENS",
    "USER_USAGE_KEY_REASONING_TOKENS",
    "USER_USAGE_KEY_CACHE_CREATION_INPUT_TOKENS",
    "USER_USAGE_KEY_CACHE_READ_INPUT_TOKENS",
    "USER_USAGE_KEY_CACHE_CREATION_1H_INPUT_TOKENS",
    "USER_USAGE_KEYS",
    "COST_PRICING_HEADER_CURRENCY_KEY",
    "COST_PRICING_HEADER_UNIT_KEY",
    "COST_PRICING_PRICES_SUBTREE_KEY",
    "COST_PRICING_PRICE_KEY_INPUT_TOKENS",
    "COST_PRICING_PRICE_KEY_OUTPUT_TOKENS",
    "COST_PRICING_PRICE_KEY_REASONING_TOKENS",
    "COST_PRICING_PRICE_KEY_CACHE_CREATION_INPUT_TOKENS",
    "COST_PRICING_PRICE_KEY_CACHE_READ_INPUT_TOKENS",
    "COST_PRICING_PRICE_KEY_TOTAL_TOKENS",
    "COST_PRICING_PRICE_KEY_CACHE_CREATION_1H_INPUT_TOKENS",
    "COST_PRICING_PRICE_KEYS",
    "PRICING_RESPONSE_KEY_PRICING_UUID",
    "PRICING_RESPONSE_KEY_CURRENCY",
    "PRICING_RESPONSE_KEY_AMOUNT",
    "PRICING_RESPONSE_KEY_USER_USAGE",
    "PRICING_RESPONSE_KEY_BREAKDOWN",
    "PRICING_RESPONSE_KEY_BILLING_STRATEGY",
    "BILLING_STRATEGY_KEY_TOKENS_MULTIPLIER",
    "BILLING_STRATEGY_KEY_TOKENS_PRICE_ADJUSTMENT_PERCENT",
    "BILLING_STRATEGY_KEY_STRATEGY_SCALAR",
    "STREAM_EVENT_TYPE_PRICING",
]
