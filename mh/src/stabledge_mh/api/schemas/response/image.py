from typing import Any

from pydantic import BaseModel, Field

from stabledge_mh.config.constants import (
    DEFAULT_IMAGE_MODE,
    IMAGE_CONSTRAINT_BACKGROUND_VALUES_KEY,
    IMAGE_CONSTRAINT_MODE_REQUIRED_KEY,
    IMAGE_CONSTRAINT_MODE_VALUES_KEY,
    IMAGE_CONSTRAINT_OUTPUT_FORMAT_VALUES_KEY,
    IMAGE_CONSTRAINT_QUALITY_LEVELS_KEY,
    IMAGE_SIZE_CONSTRAINT_PRESET_SIZES_BY_TIER_KEY,
)


class ImageModelCapabilitySummary(BaseModel):
    """Flattened capability summary for UI dropdowns.

    The hub derives these arrays from ``size_constraints`` and
    ``constraints`` so the UI never needs to read provider yaml or run the
    preset-size algorithm itself. Empty lists / dicts mean "the model
    yaml does not declare this dimension"; the UI should fall back to its
    free-text input mode (e.g. manual ``WIDTHxHEIGHT``).

    Field semantics follow the image model YAML schema (added together
    with the flattened ``/v1/image/models`` capabilities):

    * ``size_tiers`` —— ``preset_sizes_by_tier`` 的 key 集合
      (``["1K", "2K", ...]``).
    * ``supported_aspect_ratios`` —— preset 表里出现过的 aspect_ratio 并集
      (即"该模型选定 size 后能选哪些比例"; enum 模式下推断自 enum_sizes).
    * ``quality_levels`` —— ``constraints.quality_levels`` 原样.
    * ``preset_sizes_by_tier`` —— 二维查表 (tier × aspect → "WxH") 原样;
      UI 直接 ``[tier][aspect]`` 取出像素值发给 hub.
    """

    size_tiers: list[str] = Field(default_factory=list)
    supported_aspect_ratios: list[str] = Field(default_factory=list)
    quality_levels: list[str] = Field(default_factory=list)
    background_values: list[str] = Field(default_factory=list)
    output_format_values: list[str] = Field(default_factory=list)
    preset_sizes_by_tier: dict[str, dict[str, str]] = Field(default_factory=dict)
    mode_values: list[str] = Field(
        default_factory=lambda: [DEFAULT_IMAGE_MODE],
        description=(
            "Allowed values for the unified ``mode`` request field. "
            '``["none"]`` means the model has no provider-specific '
            "modes; non-default lists (e.g. Volcengine Seedream) expose "
            "the full mode menu the UI/SDK can render. Values stay "
            "string-only so existing clients keep working; localised "
            "display text is surfaced separately through "
            "``mode_labels``."
        ),
    )
    mode_labels: dict[str, str] = Field(
        default_factory=dict,
        description=(
            "Optional display labels keyed by ``mode_values`` entries. "
            "Populated when the model YAML declares ``mode_values`` "
            "with the ``{mode: label}`` tagged form (e.g. Volcengine "
            'Seedream\'s ``- text_to_image: "文生单图"``). UI '
            "consumers may render ``mode_labels[mode]`` instead of "
            "the raw identifier. Entries are absent for modes that "
            "did not declare a label."
        ),
    )
    mode_required: bool = Field(
        default=False,
        description=(
            "When true (Volcengine Seedream), callers MUST pass a "
            "concrete ``mode`` value; ``mode=none`` is rejected as "
            "``VALIDATION_ERROR``. When false, ``mode=none`` is the "
            "documented default."
        ),
    )

    @classmethod
    def from_constraints(
        cls,
        size_constraints: dict[str, Any] | None,
        constraints: dict[str, Any] | None,
    ) -> "ImageModelCapabilitySummary":
        """Project YAML ``size_constraints`` / ``constraints`` into UI arrays.

        Shared by the two model-discovery endpoints
        (``GET /v1/image/provider-models`` and ``GET /v1/image/models``) so
        the four UI dropdown arrays (``size_tiers`` /
        ``supported_aspect_ratios`` / ``quality_levels`` /
        ``preset_sizes_by_tier``) are derived from a single algorithm.
        ``GET /v1/image/status`` deliberately does **not** call this method:
        the domain health probe only reports ``model_count`` and never
        leaks capability data into the message field.

        Empty lists / dict mean "the model yaml does not declare this
        dimension"; the UI should fall back to its free-text input mode.
        """
        size_tiers: list[str] = []
        supported_aspect_ratios: list[str] = []
        preset_sizes_by_tier: dict[str, dict[str, str]] = {}
        if size_constraints:
            raw_table = size_constraints.get(IMAGE_SIZE_CONSTRAINT_PRESET_SIZES_BY_TIER_KEY)
            if isinstance(raw_table, dict):
                ratio_set: dict[str, None] = {}
                for tier_key, ratio_map in raw_table.items():
                    if not isinstance(tier_key, str) or not isinstance(ratio_map, dict):
                        continue
                    normalized: dict[str, str] = {}
                    for ratio_key, size_value in ratio_map.items():
                        if not isinstance(ratio_key, str) or not isinstance(size_value, str):
                            continue
                        normalized[ratio_key] = size_value
                        ratio_set.setdefault(ratio_key, None)
                    if normalized:
                        preset_sizes_by_tier[tier_key] = normalized
                        if tier_key not in size_tiers:
                            size_tiers.append(tier_key)
                supported_aspect_ratios = list(ratio_set.keys())

        quality_levels: list[str] = []
        background_values: list[str] = []
        output_format_values: list[str] = []
        mode_values: list[str] = []
        mode_labels: dict[str, str] = {}
        mode_required = False
        if constraints:
            raw_levels = constraints.get(IMAGE_CONSTRAINT_QUALITY_LEVELS_KEY)
            if isinstance(raw_levels, list):
                for level in raw_levels:
                    if isinstance(level, str) and level not in quality_levels:
                        quality_levels.append(level)
            raw_backgrounds = constraints.get(IMAGE_CONSTRAINT_BACKGROUND_VALUES_KEY)
            if isinstance(raw_backgrounds, list):
                background_values = [value for value in raw_backgrounds if isinstance(value, str)]
            raw_output_formats = constraints.get(IMAGE_CONSTRAINT_OUTPUT_FORMAT_VALUES_KEY)
            if isinstance(raw_output_formats, list):
                output_format_values = [
                    value for value in raw_output_formats if isinstance(value, str)
                ]
            raw_modes = constraints.get(IMAGE_CONSTRAINT_MODE_VALUES_KEY)
            if isinstance(raw_modes, list):
                # Local import keeps the schema module free of an
                # application-layer dependency at import time while
                # still reusing the single source of truth for the
                # mode-entry shape (str | single-key dict).
                from stabledge_mh.application.services.image_generation_mode import (
                    parse_mode_value_entry,
                )

                for entry in raw_modes:
                    value, label = parse_mode_value_entry(entry)
                    if value is None or value in mode_values:
                        continue
                    mode_values.append(value)
                    if label is not None:
                        mode_labels[value] = label
            raw_required = constraints.get(IMAGE_CONSTRAINT_MODE_REQUIRED_KEY)
            if isinstance(raw_required, bool):
                mode_required = raw_required
        if not mode_values:
            # YAML-side default: model declares no special modes, so
            # ``mode=none`` is the only legal value.
            mode_values = [DEFAULT_IMAGE_MODE]

        return cls(
            size_tiers=size_tiers,
            supported_aspect_ratios=supported_aspect_ratios,
            quality_levels=quality_levels,
            background_values=background_values,
            output_format_values=output_format_values,
            preset_sizes_by_tier=preset_sizes_by_tier,
            mode_values=mode_values,
            mode_labels=mode_labels,
            mode_required=mode_required,
        )


class ImageProviderOptionResponse(BaseModel):
    """Provider aggregate for UI filters and dropdown grouping."""

    provider: str
    models: list[str] = Field(default_factory=list)


class ImageCapabilityPricingResponse(BaseModel):
    """User-side pricing summary surfaced alongside model capabilities.

    The hub stores image prices in major currency units
    (``pricing.price_per_image``). This summary exposes the value as a
    string-encoded decimal so clients in other languages do not silently
    round it.

    Unit boundary (intentional split):

    * Rate-sheet surfaces (``/v1/image/capability*`` and the ``pricing``
      block on ``/v1/image/models``) → **major units** (this schema).
      Matches the ``pricing.price_per_image`` column unit so callers can
      reproduce the rate locally without conversion.
    * Per-call surfaces (``/v1/image/generations`` /
      ``/v1/image/edits``) → **major units** (yuan / dollars), handled
      by :class:`ImagePricingResponse` further down.

    ``dimension_multipliers`` is preserved verbatim from the pricing
    row's JSONB column so callers can replicate the size / quality
    multipliers locally if they need to display a derived price.
    """

    price_per_image: str | None = Field(
        default=None,
        description=(
            "Per-image base price in major currency units, string-encoded decimal "
            '(e.g. ``"7.745"``). ``None`` when the bound pricing row '
            "does not declare a per-image price (e.g. the row is "
            "configured for ``per_token`` or ``per_second`` modes)."
        ),
    )
    currency: str | None = Field(
        default=None,
        description=("Currency code recorded on the pricing row (``CNY`` / ``USD`` / ...)."),
    )
    dimension_multipliers: dict[str, Any] = Field(
        default_factory=dict,
        description=(
            "Verbatim ``pricing.dimension_multipliers`` JSON: optional "
            '``{"size": {...}, "quality": {...}}`` map used by the '
            "per-image calculator to scale the base price."
        ),
    )
    pricing_mode: str | None = Field(
        default=None,
        description=(
            "Billing track of the bound pricing row: ``per_image`` or "
            "``per_token``. Token price fields below are only populated "
            "for ``per_token`` rows."
        ),
    )
    price_per_million_input_tokens: str | None = Field(
        default=None,
        description="per_token: text input price per million tokens (major units).",
    )
    price_per_million_image_input_tokens: str | None = Field(
        default=None,
        description=(
            "per_token: image (reference image) input price per million "
            "tokens. ``None`` means image input is billed at the text "
            "input price."
        ),
    )
    price_per_million_cache_read_input_tokens: str | None = Field(
        default=None,
        description=(
            "per_token: cached input price per million tokens. ``None`` "
            "means cached input is billed at the text input price."
        ),
    )
    price_per_million_output_tokens: str | None = Field(
        default=None,
        description="per_token: image output price per million tokens.",
    )
    price_per_million_thoughts_tokens: str | None = Field(
        default=None,
        description=(
            "per_token: thinking tokens price per million tokens. ``None`` "
            "means thinking tokens are not billed."
        ),
    )
    fallback_price_per_image: str | None = Field(
        default=None,
        description=(
            "per_token: per-image price used when the provider reports no "
            "token usage (scaled by ``dimension_multipliers``, not by "
            "``tokens_multiplier``). ``None`` = such calls are not billed."
        ),
    )
    tokens_multiplier: str | None = Field(
        default=None,
        description=(
            "per_token: multiplier applied to the token subtotal. ``None`` means 1 (no adjustment)."
        ),
    )
    price_per_million_text_output_tokens: str | None = Field(
        default=None,
        description=(
            "per_token: text output price per million tokens (text the model "
            "returns alongside the image). ``None`` means text output is billed "
            "at ``price_per_million_output_tokens``."
        ),
    )


class ConfiguredImageModelOptionResponse(BaseModel):
    """SQL-configured image model safe for caller/UI discovery.

    A model is included only when ``multimedia_models`` has at least one
    active endpoint row with the provider-specific runtime credentials
    populated. URL-style providers require ``base_url`` plus a key; SDK-style
    Vertex AI requires a key/ADC sentinel plus ``extra_config.credential_kind``.
    The actual URL/key are intentionally not exposed.

    The endpoint also overlays YAML capability data on top of SQL routing
    data (see ``SqlImageModelRegistryService._project_with_yaml_overlay``)
    so UI consumers receive a single flattened ``capability_summary``
    they can render directly into dropdowns without re-parsing yaml.
    """

    model: str = Field(description="client-facing model_id to send in requests")
    provider: str
    provider_model: str
    configured_endpoints: list[str] = Field(default_factory=list)
    uuid: str | None = None
    pricing_id: int | None = None
    display_name: str | None = Field(
        default=None,
        description=(
            "Operator-curated display label. The SQL-backed catalog source "
            "is reserved for the model governance API."
        ),
    )
    description: str | None = Field(
        default=None,
        description=(
            "Operator-curated description; safe to render directly in UI "
            "once supplied by the model governance API."
        ),
    )
    default_params: dict[str, Any] = Field(default_factory=dict)
    size_constraints: dict[str, Any] | None = None
    constraints: dict[str, Any] | None = None
    capability_summary: ImageModelCapabilitySummary = Field(
        default_factory=ImageModelCapabilitySummary
    )
    pricing: ImageCapabilityPricingResponse | None = Field(
        default=None,
        description=(
            "User-side pricing summary sourced from "
            "``model_catalog.pricing_id`` -> ``pricing``. "
            "``None`` when the SQL row has no catalog binding or the "
            "bound pricing row was retired. See "
            "``/v1/image/capability*`` for the full capability "
            "details; this endpoint stays focused on runtime selection."
        ),
    )


class ConfiguredImageModelsResponse(BaseModel):
    """Configured SQL image models available for real calls."""

    models: list[ConfiguredImageModelOptionResponse] = Field(default_factory=list)
    providers: list[ImageProviderOptionResponse] = Field(default_factory=list)


class ImageStatusResponse(BaseModel):
    """Image-domain health probe response.

    Reports whether the YAML/registry layer behind the image domain is
    loaded and how many models the registry currently exposes. The
    endpoint is a *domain-level* health probe; it intentionally does
    **not** enumerate models, build provider groups, call upstream
    providers, or validate API keys. Consumers that need a model
    directory should call ``GET /v1/image/provider-models`` (admin
    catalog) or ``GET /v1/image/models`` (callable models).
    """

    status: str = Field(description="Probe status; ``ok`` when the registry is loaded.")
    message: str = Field(
        description=(
            "Stable user-facing message; do not parse for capability data. "
            "Pinned to ``IMAGE_DOMAIN_HEALTH_MESSAGE``."
        )
    )
    model_count: int = Field(
        ge=0,
        description=(
            "Number of models the registry currently exposes. Useful as a "
            "quick sanity signal that YAML loaded; the authoritative model "
            "directory is ``/v1/image/provider-models``."
        ),
    )


class ImageItemResponse(BaseModel):
    """One generated image artifact in the API response."""

    url: str | None = None
    b64_json: str | None = None
    thumbnail_url: str | None = None
    revised_prompt: str | None = None


class ImageUsageResponse(BaseModel):
    """Image-domain usage shape returned to callers."""

    n_images: int
    aspect_ratio: str
    size: str
    quality: str
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    input_tokens_details: dict[str, Any] | None = Field(
        default=None,
        description="Provider-compatible input token breakdown when available.",
    )
    output_tokens_details: dict[str, Any] | None = Field(
        default=None,
        description="Provider-compatible output token breakdown when available.",
    )
    raw_usage: dict[str, Any] | None = Field(
        default=None,
        description=(
            "Provider-original usage payload when available. Kept for "
            "billing/audit because providers may expose fields that the "
            "hub-normalized token counters intentionally do not flatten."
        ),
    )


class ImagePricingSideResponse(BaseModel):
    """One billing side surfaced to the caller (``user_ledger`` or
    ``ledger_amount``).

    Wire format invariants:

    * ``amount`` is a string-encoded decimal in major units (e.g. ``"0.1234"``
      yuan / dollars). The hub stores and computes image prices in the
      same major-unit amount used by this field.
      Returning a string avoids float drift across language boundaries
      and keeps the response consistent with how the
      :class:`ImagePricingCalculator` computes the value.
    * ``currency`` is the currency code recorded in
      ``multimedia_usage.*_currency`` (``CNY`` / ``USD`` / ...).
    * ``pricing_id`` points at the SQL ``pricing.id`` row that priced
      the call. Only the user side carries a meaningful id; the
      ledger side leaves it ``None`` because YAML pricing tables do
      not have a stable SQL identifier.
    """

    amount: str | None = Field(
        default=None,
        description=(
            "Total amount in major units (yuan / dollars / ...). "
            "String-encoded decimal so callers do not lose precision "
            "compared with the major-unit value stored in "
            "``multimedia_usage``. ``None`` when the hub could not "
            "compute an amount for this side (no pricing rule, no "
            "catalog binding, etc.); callers should treat it as "
            '"not billed" rather than "0".'
        ),
    )
    currency: str | None = Field(
        default=None,
        description=(
            "Currency code matching the ``multimedia_usage`` row (``CNY`` / ``USD`` / ...)."
        ),
    )
    pricing_id: int | None = Field(
        default=None,
        description=(
            "SQL ``pricing.id`` row matched for this side. Populated "
            "for ``user_ledger``; always ``None`` for ``ledger_amount`` "
            "because the ledger side prices off provider YAML, not a "
            "SQL pricing row."
        ),
    )
    amount_unit: str | None = Field(
        default=None,
        description=(
            "Amount scale: `major` is already expressed in the currency's "
            "major unit; `cents` is a legacy minor-unit amount."
        ),
    )


class ImagePricingResponse(BaseModel):
    """Minimal billing envelope returned to the caller.

    Exposes the two sides the hub already persists into
    ``multimedia_usage`` so callers can record their own consumption
    without subscribing to internal pricing/audit schemas:

    * ``user_ledger`` is the user-facing rate (priced against the SQL
      ``pricing`` row bound through ``model_catalog``).
    * ``ledger_amount`` is the provider-cost rate (priced from the
      per-provider YAML sidecar). The hub uses it as the buy-side
      number; callers may surface it for cost-of-goods analytics.

    Audit detail (``snapshot`` / ``breakdown`` / ``pricing_uuid`` /
    ``plan_code``) deliberately does **not** leak into this envelope
    -- it stays in ``multimedia_usage`` as the hub's authoritative
    ledger.
    """

    user_ledger: ImagePricingSideResponse | None = Field(
        default=None,
        description=(
            "User-facing billing snapshot. ``None`` when no SQL "
            "pricing row matched the call (e.g. catalog binding "
            "missing, rule inactive)."
        ),
    )
    ledger_amount: ImagePricingSideResponse | None = Field(
        default=None,
        description=(
            "Provider-cost billing snapshot derived from the "
            "provider YAML pricing sidecar. ``None`` when the "
            "provider has no YAML pricing rows configured."
        ),
    )
    billing_track: str | None = Field(
        default=None,
        description=(
            "How ``user_ledger`` was priced: ``per_image`` (price per "
            "image x size/quality multipliers), ``per_token`` (token "
            "axes x per-million prices x tokens_multiplier) or "
            "``per_image_fallback`` (per_token rule but the provider "
            "reported no token usage, billed at fallback_price_per_image). "
            "``None`` when ``user_ledger`` is ``None``."
        ),
    )


class ImageGenerationResponse(BaseModel):
    """Successful response for ``POST /v1/image/generations``.

    Top-level field names are pinned by invariant I6 of the cross-repo
    contract and must not be renamed in v1. New fields are additive and
    must default to ``None`` so existing callers continue to parse the
    response unchanged. ``record_id`` is absent when
    ``IMAGE_OSS_PERSIST_ENABLED`` is false.
    """

    trace_id: str
    request_id: str
    created: int
    model: str = Field(description="client-supplied model_id (slug)")
    provider: str = Field(description="provider that actually served the request")
    images: list[ImageItemResponse]
    usage: ImageUsageResponse
    record_id: str | None = Field(
        default=None,
        description=(
            "hub-side persistence id. Set when the response was "
            "uploaded to OSS and a hub record was written; ``None`` when "
            "OSS persistence is disabled or skipped."
        ),
    )
    pricing: ImagePricingResponse | None = Field(
        default=None,
        description=(
            "Minimal billing summary so callers can record their own "
            "consumption. ``None`` when the hub did not compute a "
            "snapshot for the call (logging-only billing backend, "
            "calculator not wired, failure path). ``multimedia_usage`` "
            "remains the hub's authoritative audit ledger regardless "
            "of whether this field is populated."
        ),
    )
