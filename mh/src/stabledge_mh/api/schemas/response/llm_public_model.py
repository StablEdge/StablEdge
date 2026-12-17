"""Response schemas for the public LLM model listing.

The public LLM catalog (``GET /v1/llm/public-models``) is the user-
facing counterpart to the admin ``GET /v1/llm/models`` endpoint.
Frontends and other backends consume this projection to render the
model picker, so the wire shape intentionally excludes any operator-
only fields:

* ``cost_token_pricing`` (internal cost ledger price per million)
* ``extra_config`` (free-form admin JSON on the pricing row)
* ``pricing_uuid`` / ``pricing_id`` (raw foreign keys)
* ``timeout_ms`` (runtime tuning value)

The shape mirrors the operator-curated catalog row
(``model_catalog`` with ``domain='llm'``) joined to the
``model_config`` capability columns and the resolved ``pricing`` summary.
"""

from __future__ import annotations

from datetime import datetime, time
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from stabledge_mh.config.constants import ACCESS_SCOPE_PUBLIC, PUBLIC_LLM_DOMAIN


class LlmPublicModelBrand(BaseModel):
    """Model family brand: stable lower-case ``id`` (icon key) and display ``name``.

    Not the price-list vendor (``model_vendor``), which is the company.
    """

    id: str
    name: str


class LlmPublicModelCapabilities(BaseModel):
    """Runtime capability flags forwarded from ``model_config``.

    ``supports_temperature`` exposes the user-set
    ``model_config.supports_temperature_override`` flag under a name
    that reads naturally from the frontend perspective (does the model
    let me set a temperature?). The runtime call path does NOT enforce
    the flag in this iteration; it is a display-layer hint only.

    ``default_temperature`` is the operator-recommended starting value
    read from the dedicated ``model_config.temperature`` column
    introduced by migration 018. ``default_max_tokens`` is intentionally
    not exposed on this public API in this iteration.
    """

    model_config = ConfigDict(protected_namespaces=())

    is_multimodal: bool
    has_thinking: bool
    supports_thinking_disabled: bool
    # P-034 (0.4.7): ``False`` = an LLM not meant for chat or titles (embedding,
    # rerank, ...). Such models stay listed; callers filter. Default ``True``.
    chat: bool = True
    # P-038: ``False`` = the model is declared without function calling, so
    # callers send no ``tools``. Only an explicit ``false`` says no.
    tools: bool = True
    # Thinking matrix v2 capability flags. Public consumers (frontends,
    # downstream backends) read them to render the four-state thinking
    # switch. The configurable effort surface moved to the top-level
    # ``thinking_efforts`` field on :class:`LlmPublicModelResponse`.
    thinking_forced: bool = False
    default_thinking: bool = False
    reasoning_surface: str
    context_window_tokens: int | None = None
    supports_temperature: bool
    default_temperature: float | None = None
    cache_mode: Literal[
        "anthropic_breakpoint",
        "automatic_prefix",
        "prefix_with_affinity",
        "provider_auto",
        "observe_only",
    ] = "observe_only"
    supports_top_level_cache_control: bool = False
    supports_block_cache_control: bool = False
    supports_prompt_cache_key: bool = False
    input_tokens_include_cache: bool = False
    # Cache durations a caller may pick (``cache_control.ttl`` literals such as
    # ``"5m"`` / ``"1h"``). Always a list; empty means no choice. The default is
    # one of the list, or ``None`` when the list is empty (alignment doc 2.2).
    prompt_cache_ttls: list[str] = Field(default_factory=list)
    prompt_cache_ttl_default: str | None = None
    # Model family brand, ``None`` when the name matches no family. Kept inside
    # ``capabilities`` so callers that pass the block through whole carry it.
    brand: LlmPublicModelBrand | None = None


class LlmPublicModelPricing(BaseModel):
    """User-facing pricing summary for the LLM model.

    Token prices are surfaced as string-encoded decimals in
    ``per_million_tokens`` to preserve precision across the JSON
    boundary. ``extra_config`` is deliberately omitted from the public
    surface — operators can still inspect it through
    ``GET /v1/pricing`` (admin only).
    """

    model_config = ConfigDict(protected_namespaces=())

    pricing_mode: str
    currency: str
    status: str
    price_per_million_input_tokens: str | None = None
    price_per_million_output_tokens: str | None = None
    price_per_million_thoughts_tokens: str | None = None
    price_per_million_cache_creation_input_tokens: str | None = None
    price_per_million_cache_read_input_tokens: str | None = None
    # 1h cache-write price; null = 1h writes bill at the cache-write price.
    price_per_million_cache_creation_1h_input_tokens: str | None = None


class LlmPublicUserPrices(BaseModel):
    """User-side effective prices only; cost prices never enter this schema."""

    input: str | None = None
    output: str | None = None
    reasoning: str | None = None
    cache_creation: str | None = None
    cache_read: str | None = None
    total: str | None = None


class LlmPublicPricingBand(BaseModel):
    band_id: str
    display_name: str


class LlmPublicContextGradientBand(BaseModel):
    band_id: str
    display_name: str
    max_context_tokens: int
    user_prices: LlmPublicUserPrices
    currency: str


class LlmPublicContextGradient(BaseModel):
    enabled: bool = False
    threshold_basis: Literal["input_context_tokens"] = "input_context_tokens"
    tokens_multiplier: str = "1"
    bands: list[LlmPublicContextGradientBand] = Field(default_factory=list)


class LlmPublicPricingTimeWindow(BaseModel):
    weekday_mask: int
    local_start: time
    local_end: time


class LlmPublicPeakValleyBand(BaseModel):
    band_id: str
    display_name: str
    is_fallback: bool
    sort_order: int
    windows: list[LlmPublicPricingTimeWindow] = Field(default_factory=list)
    user_prices: LlmPublicUserPrices
    currency: str
    context_gradient_bands: list[LlmPublicContextGradientBand] = Field(default_factory=list)


class LlmPublicPricingControls(BaseModel):
    """Safe UI controls derived from the active pricing policy."""

    peak_valley_enabled: bool = False
    current_band: LlmPublicPricingBand | None = None
    next_band: LlmPublicPricingBand | None = None
    next_switch_at_utc: datetime | None = None
    next_switch_local_time: datetime | None = None
    timezone: str | None = None
    time_bands: list[LlmPublicPeakValleyBand] = Field(default_factory=list)
    context_gradient: LlmPublicContextGradient = Field(default_factory=LlmPublicContextGradient)


class LlmPublicApiPool(BaseModel):
    """Non-sensitive dedicated-pool summary.

    Present only on ``access_scope='dedicated'`` rows. Intentionally
    excludes every credential field (``api_key`` / ``base_url`` etc.):
    the public surface only identifies *which* pool gates the model.
    """

    model_config = ConfigDict(protected_namespaces=())

    uuid: str
    pool_code: str
    display_name: str | None = None


class LlmPublicModelResponse(BaseModel):
    """One row in the public LLM catalog listing.

    ``tokens_price_adjustment_percent`` is the sell-side
    markup / discount applied on top of ``pricing`` per call. It is
    rendered as a **pre-formatted display string** (e.g. ``"16%"``,
    ``"-10%"``, ``"0%"``) so the frontend can paint the value directly
    without re-implementing the number→percent conversion or worrying
    about locale-specific decimal separators. Trailing zeros are
    trimmed (``16.0`` → ``"16%"``, ``16.5`` → ``"16.5%"``) and the sign
    is preserved verbatim (no leading ``+`` for positives, ``-`` is
    kept on negatives — matches the convention the user wrote in
    spec). See :class:`LlmPublicModelDTO` for the placement rationale
    (top-level, not nested under ``pricing``).

    The admin response ``/v1/llm/models`` keeps the raw ``float`` so
    the edit form can round-trip the value into ``a-input-number``;
    the public response trades that round-trip ability for a clean
    display contract because anonymous consumers never edit.

    The companion ``tokens_multiplier`` column from migration 019 is
    intentionally NOT exposed on this public surface.
    """

    model_config = ConfigDict(protected_namespaces=())

    model_id: str
    domain: Literal["llm"] = Field(default=PUBLIC_LLM_DOMAIN)
    sort_order: int
    provider: str
    provider_model_name: str
    display_name: str | None = None
    description: str | None = None
    tags: list[Any] = Field(default_factory=list)
    pricing: LlmPublicModelPricing | None = None
    pricing_controls: LlmPublicPricingControls = Field(default_factory=LlmPublicPricingControls)
    capabilities: LlmPublicModelCapabilities
    tokens_price_adjustment_percent: str = Field(
        default="0%",
        description=("Per-call billing markup / discount as a display string."),
    )
    auto_naming: bool = Field(
        default=False,
        description=("Whether this is the single model selected for automatic chat naming."),
    )
    thinking_efforts: list[dict[str, Any]] = Field(
        default_factory=list,
        description=(
            "Operator-defined menu of selectable thinking effort options"
            " round-tripped from ``model_config.thinking_efforts``"
            " (migration 029). Empty list when the model exposes no"
            " configurable effort surface (the on/off matrix still"
            " governs whether the model thinks at all). Each entry has"
            " the shape ``{id, display_name, wire, is_default}``;"
            " ``wire`` is ``null`` for no-effort options or"
            " ``{type, field, value}`` for wire-bound options. At most"
            " one option carries ``is_default: true``. Callers select a"
            " tier by sending its ``id`` as ``reasoning_effort`` on the"
            " ``/v1/messages`` request."
        ),
    )
    thinking_effort: dict[str, Any] | None = Field(
        default=None,
        description=(
            "The *default* (preselected) thinking effort tier for this"
            " model, derived from the ``thinking_efforts`` option flagged"
            " ``is_default`` (migration 032). Front-ends use it to"
            " preselect a tier; the runtime applies it when the caller"
            " omits ``reasoning_effort``. ``null`` when the model exposes"
            " no effort menu."
        ),
    )
    access_scope: Literal["public", "dedicated"] = Field(
        default=ACCESS_SCOPE_PUBLIC,
        description=(
            "``public`` for models any caller may use; ``dedicated`` for"
            " models bound to an ``api_pool`` (migration 038) that only"
            " companies with an active assignment can list and call. The"
            " listing already filters dedicated models by the caller's"
            " ``X-Company-UUID``; this field lets the frontend badge them."
        ),
    )
    is_dedicated: bool = Field(
        default=False,
        description=(
            "Convenience boolean for model pickers. Equivalent to"
            " ``access_scope == 'dedicated'``; provided so clients do not"
            " infer dedicated status from ``display_name``."
        ),
    )
    api_pool: LlmPublicApiPool | None = Field(
        default=None,
        description=(
            "Non-sensitive summary of the dedicated pool gating this"
            " model. Present only when ``access_scope='dedicated'``;"
            " never carries credentials."
        ),
    )


class LlmPublicModelSuccessor(BaseModel):
    """One ``from_model_id -> to_model_id`` successor edge (migration 131)."""

    model_config = ConfigDict(protected_namespaces=())

    from_model_id: str = Field(
        description="Retired model id a client may still hold.",
    )
    to_model_id: str = Field(
        description=(
            "Model id that takes over ``from_model_id``. Either listed in"
            " ``items`` or itself the ``from_model_id`` of another edge"
            " (multi-hop chains are not flattened)."
        ),
    )


class LlmPublicModelsListResponse(BaseModel):
    """Envelope for ``GET /v1/llm/public-models``."""

    model_config = ConfigDict(protected_namespaces=())

    items: list[LlmPublicModelResponse]
    successors: list[LlmPublicModelSuccessor] = Field(
        default_factory=list,
        description=(
            "Successor edges trimmed for the caller company: at most one"
            " edge per ``from_model_id``, sorted by ``from_model_id``; every"
            " ``to_model_id`` eventually reaches a model in ``items``."
            " Empty when the successor registry is unavailable."
        ),
    )
