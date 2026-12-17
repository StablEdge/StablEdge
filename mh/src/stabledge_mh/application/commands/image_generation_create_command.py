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
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.domain.models.image_pricing_lock import ImagePricingLock


@dataclass(slots=True)
class ImageGenerationCreateCommand:
    """Application-layer command for ``POST /v1/image/generations``.

    The command isolates the application service from API schema changes;
    the API route layer maps the Pydantic request into this dataclass and
    injects tracing identifiers from request middleware state.

    :ivar trace_id: distributed trace identifier.
    :ivar request_id: per-request identifier.
    :ivar model_id: client-supplied model slug.
    :ivar prompt: text prompt describing the desired image.
    :ivar billing_identity: P1.5 caller identity triple
        (``user_uuid`` / ``company_uuid`` / ``caller_service``)
        produced by
        :func:`app.domain.models.caller_identity.build_billing_identity_from_headers`
        (HTTP path: ``Depends(get_billing_identity)``). The field is
        **mandatory** so a command for the production billing path
        cannot be constructed without a fully-validated identity --
        any future non-HTTP entry point (queue worker, background
        job) MUST build its own :class:`BillingIdentity` rather than
        relying on a silent ``None`` fallback.
    :ivar image_urls: optional reference images (image-to-image).
    :ivar aspect_ratio: aspect ratio hint.
    :ivar size: optional pixel/size hint.
    :ivar quality: provider-specific quality tier.
    :ivar mode: provider/model specific mode (e.g. Volcengine
        Seedream group output). Default ``none`` means "no special
        mode" and adapters must not parse it.
    :ivar n: number of images to return (1..10).
    :ivar response_format: ``url`` or ``b64_json``.
    :ivar normalize_to_oss: reserved flag (stored but ignored for now).
    :ivar extra: provider-specific passthrough.
    :ivar user: OpenAI-compatible end-user identifier from the
        request body. Kept verbatim for **provider attribution and
        request echoing only**. Does NOT drive the caller identity --
        the usage record's ``user_uuid`` is filled from
        :attr:`billing_identity` (header-sourced) so callers cannot
        inject arbitrary strings into the audit UUID column via the
        request body.
    :ivar capability: route capability for adapter dispatch
        (``IMAGE_GENERATION`` for ``/v1/image/generations`` callers,
        ``IMAGE_EDIT`` for ``/v1/image/edits`` callers). Adapters read
        this from ``RelayContext.capability`` to choose between
        Azure ``/images/generations`` and ``/images/edits`` endpoints.
        Defaults to ``IMAGE_GENERATION`` so existing callers
        constructing the command without this argument keep their
        previous behaviour.
    :ivar task_id: async job id when the command is replayed by the
        image job worker; keys the idempotent ``multimedia_usage``
        write (``domain='image'``, ``task_id``). ``None`` for sync calls.
    :ivar pricing_lock: user-side pricing lock taken at async submit.
        ``None`` keeps live pricing resolution (sync calls, legacy jobs).
    """

    trace_id: str
    request_id: str
    model_id: str
    prompt: str
    billing_identity: BillingIdentity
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
    capability: RouteCapabilityEnum = RouteCapabilityEnum.IMAGE_GENERATION
    task_id: str | None = None
    pricing_lock: ImagePricingLock | None = None
