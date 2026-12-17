from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.config.constants import (
    DEFAULT_IMAGE_ASPECT_RATIO,
    DEFAULT_IMAGE_MODE,
    DEFAULT_IMAGE_N,
    DEFAULT_IMAGE_NORMALIZE_TO_OSS,
    DEFAULT_IMAGE_QUALITY,
    DEFAULT_IMAGE_RESPONSE_FORMAT,
    DEFAULT_IMAGE_SIZE,
)


@dataclass(slots=True)
class ImageGenerationRequest:
    """Internal domain payload for ``/v1/image/generations``.

    Distinct from the API ``ImageGenerationRequest`` Pydantic schema in
    ``app/api/schemas/request/image.py``; the application service maps the
    API model into this domain dataclass before invoking adapter calls.

    :ivar trace_id: distributed trace identifier.
    :ivar request_id: per-request identifier.
    :ivar model_id: client model slug from the request body.
    :ivar prompt: text prompt describing the desired image.
    :ivar image_urls: optional reference images for image-to-image. Adapters
        may fetch them or pass through depending on provider semantics.
    :ivar aspect_ratio: ``auto`` plus a fixed set of common ratios.
    :ivar size: optional pixel-level size hint (``""`` means provider default;
        non-empty values like ``2K``/``1024x1024`` are passed to the adapter).
    :ivar quality: provider-specific quality tier.
    :ivar mode: provider/model specific mode (e.g. Volcengine
        Seedream's ``text_to_images`` group generation). ``none`` is the
        documented no-op sentinel; providers that require an explicit
        mode (``constraints.mode_required=true``) reject ``none``.
    :ivar n: number of images to generate (1..10).
    :ivar response_format: ``url`` or ``b64_json`` per OpenAI Images API.
    :ivar normalize_to_oss: reserved flag; stored but adapters
        ignore the value (no OSS normalization yet).
    :ivar extra: provider-specific escape hatch; passed through to adapters.
    :ivar user: OpenAI-compatible opaque end-user identifier echoed
        verbatim to upstream providers for **attribution only**. After
        P1.5 this field is decoupled from the audit identity --
        ``multimedia_usage.user_uuid`` is sourced from the mandatory
        ``X-User-UUID`` HTTP header (validated by
        :func:`app.api.dependencies.request_identity.get_billing_identity`),
        so a value supplied here does NOT influence the billing
        ledger, rate limiting, or row attribution.
    """

    trace_id: str
    request_id: str
    model_id: str
    prompt: str
    image_urls: list[str] = field(default_factory=list)
    aspect_ratio: str = DEFAULT_IMAGE_ASPECT_RATIO
    size: str = DEFAULT_IMAGE_SIZE
    quality: str = DEFAULT_IMAGE_QUALITY
    background: str = "auto"
    output_format: str = "auto"
    mode: str = DEFAULT_IMAGE_MODE
    n: int = DEFAULT_IMAGE_N
    response_format: str = DEFAULT_IMAGE_RESPONSE_FORMAT
    normalize_to_oss: bool = DEFAULT_IMAGE_NORMALIZE_TO_OSS
    extra: dict[str, Any] = field(default_factory=dict)
    user: str | None = None
