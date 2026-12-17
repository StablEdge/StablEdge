from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any


@dataclass(slots=True)
class ImagePricingSide:
    """One side of a billing snapshot exposed back to the caller.

    Field semantics deliberately mirror the columns the
    :class:`SqlAlchemyImageUsageBillingRepository` writes into
    ``multimedia_usage`` so the API layer can map the dataclass into a
    response shape without re-running ``ImagePricingCalculator``:

    * The internal unit is the currency's major unit, e.g. CNY yuan or
      USD dollars. The API layer serialises the same Decimal value as a
      string without unit conversion.
    * ``pricing_id`` is meaningful only on the user side -- it points at
      the matched ``pricing.id`` row in SQL. The ledger side always
      carries ``None`` because per-row YAML pricing tables do not have
      a stable database id.

    :ivar amount: total amount in the currency's major unit. ``None`` when the
        calculator could not produce a value (no provider YAML, no SQL
        catalog binding, etc.); callers should treat ``None`` as
        "billing not computed" and not as "zero".
    :ivar currency: currency code (``CNY`` / ``USD`` / ...). Always
        populated by the calculator -- defaults are picked from
        configuration rather than left ambiguous.
    :ivar pricing_id: SQL ``pricing.id`` matched for the user side;
        ``None`` for the ledger side and when no SQL row matched.
    """

    amount: Decimal | None = None
    currency: str | None = None
    pricing_id: int | None = None
    amount_unit: str = "major"


@dataclass(slots=True)
class ImagePricing:
    """Pair of pricing snapshots returned to the unified image API.

    Wraps the two sides the hub already persists into
    ``multimedia_usage`` so the API layer can surface a minimal,
    high-level billing summary to upstream callers without exposing the
    internal ``snapshot`` / ``breakdown`` audit blobs.

    The wrapper is set to ``None`` only when the calculator did not run
    at all (logging-only mode, calculator not wired, failure path).
    When the calculator ran, the wrapper is present and each side is
    independently nullable: a side is ``None`` only when its
    ``amount`` is ``None`` (no rule matched, catalog binding
    missing, etc.) -- ``Decimal("0")`` remains a valid, populated
    amount.
    """

    user_ledger: ImagePricingSide | None = None
    ledger_amount: ImagePricingSide | None = None
    # Track the user-side amount was computed on (``per_image`` /
    # ``per_token`` / ``per_image_fallback``). ``None`` when the user
    # side has no amount (unbillable, no binding, failure path).
    billing_track: str | None = None


@dataclass(slots=True)
class ImageItem:
    """One generated image artifact.

    Exactly one of ``url`` / ``b64_json`` is populated, depending on the
    request's ``response_format``. ``revised_prompt`` is set when the
    upstream provider rewrites the prompt (e.g. OpenAI gpt-image).
    """

    url: str | None = None
    b64_json: str | None = None
    thumbnail_url: str | None = None
    revised_prompt: str | None = None


@dataclass(slots=True)
class ImageUsage:
    """Image-domain usage metric for billing.

    Token counters are kept (defaulted to 0) because some providers, like
    OpenAI ``gpt-image-2``, return token-style usage even for image calls;
    storing them as zeros for pure image providers preserves a stable
    log-line shape for the LoggingOnly billing hook.

    Typed billing axes (dual-track image pricing): every provider parser
    normalises its upstream usage into the fields below so the
    ``per_token`` calculator never reads provider-specific dicts.

    :ivar text_input_tokens: *uncached* text prompt tokens.
    :ivar image_input_tokens: *uncached* reference-image input tokens.
    :ivar cached_input_tokens: cached prompt tokens (text + image). The
        three input axes are disjoint: ``text + image + cached`` equals
        the provider's total prompt tokens, so no token is billed twice.
    :ivar image_output_tokens: generated-image output tokens.
    :ivar text_output_tokens: text output tokens the model returned
        alongside the image (OpenAI-shape
        ``output_tokens_details.text_tokens``). Disjoint from
        ``image_output_tokens``: ``image + text == output_tokens``.
        ``0`` when the provider did not report a text split (and always
        ``0`` on the Gemini / Vertex path).
    :ivar thoughts_tokens: reasoning/thinking tokens reported separately
        from ``image_output_tokens`` (Gemini); ``0`` elsewhere.
    :ivar token_usage_reported: ``True`` only when the upstream response
        carried a usable token usage block. ``False`` means the token
        axes above are not trustworthy and ``per_token`` billing must
        fall back (or refuse) instead of billing ``0``.
    :ivar output_detail_image_tokens: raw upstream
        ``output_tokens_details.image_tokens`` (``None`` = not reported).
        Diagnostics only -- never billed directly.
    :ivar output_detail_text_tokens: raw upstream
        ``output_tokens_details.text_tokens`` (``None`` = not reported).
        Diagnostics only -- never billed directly.
    """

    n_images: int
    aspect_ratio: str
    size: str
    quality: str
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    input_tokens_details: dict[str, Any] | None = None
    output_tokens_details: dict[str, Any] | None = None
    raw_usage: dict[str, Any] | None = None
    text_input_tokens: int = 0
    image_input_tokens: int = 0
    cached_input_tokens: int = 0
    image_output_tokens: int = 0
    thoughts_tokens: int = 0
    token_usage_reported: bool = False
    text_output_tokens: int = 0
    output_detail_image_tokens: int | None = None
    output_detail_text_tokens: int | None = None


@dataclass(slots=True)
class ImageGenerationResult:
    """Provider-normalized result of one image generation call.

    :ivar provider: provider string from the adapter's vantage point
        (matches the upstream identifier returned to the API client).
    :ivar model: provider-side model name (e.g. ``doubao-seedream-...``).
    :ivar images: ordered list of generated artifacts.
    :ivar usage: image-domain usage metric for billing.
    :ivar created: unix epoch seconds; populated by adapters or the
        application service when missing.
    :ivar record_id: hub-side persistence identifier set by the
        application service after a successful OSS upload + record
        write. ``None`` when ``IMAGE_OSS_PERSIST_ENABLED`` is
        false or when the request was not persisted.
    :ivar pricing: minimal billing summary surfaced back to the caller
        so it can record its own consumption. The wrapper is ``None``
        in the same scenarios as
        :class:`ImageUsageBillingRepository.create_image_record`
        returning ``None`` (logging-only repository, calculator not
        wired, failure path). Internal audit detail continues to live
        in ``multimedia_usage`` and is intentionally not copied here.
    """

    provider: str
    model: str
    images: list[ImageItem] = field(default_factory=list)
    usage: ImageUsage | None = None
    created: int = 0
    record_id: str | None = None
    pricing: ImagePricing | None = None
