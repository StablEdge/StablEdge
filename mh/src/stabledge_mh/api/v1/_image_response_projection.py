"""Shared request -> command and result -> response projection for
``POST /v1/image/generations`` and ``POST /v1/image/edits``.

Before P1-2 the two routes carried two near-identical
:class:`ImageGenerationCreateCommand` constructors and two
near-identical ``ImageGenerationResponse(...)`` builders. The
duplication routinely drifted (one route forgot to forward a new
field; the pricing projection was almost copy-pasted). This
helper module is the single source of truth so the two routes
**cannot** drift in:

* The set / names / null semantics of fields forwarded into
  :class:`ImageGenerationCreateCommand`.
* The set / names / null semantics of fields written into
  :class:`ImageGenerationResponse`.
* The already-computed major-unit amount projection for
  ``ImagePricing`` / ``ImagePricingSide``.

The helpers do **not** access repositories / application services.
They are pure projections so they can be unit-tested without spinning
up FastAPI; the route-level integration tests (``dict-equality``
snapshots in ``tests/integration/test_image_response_snapshots.py``)
guard the wire shape end-to-end.
"""

from __future__ import annotations

from stabledge_mh.api.schemas.request import ImageGenerationRequest
from stabledge_mh.api.schemas.response import (
    ImageGenerationResponse,
    ImageItemResponse,
    ImagePricingResponse,
    ImagePricingSideResponse,
    ImageUsageResponse,
)
from stabledge_mh.application.commands.image_generation_create_command import (
    ImageGenerationCreateCommand,
)
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.domain.models.image_generation_result import (
    ImageGenerationResult,
    ImagePricing,
    ImagePricingSide,
    ImageUsage,
)


def command_from_generation_request(
    *,
    request: ImageGenerationRequest,
    billing_identity: BillingIdentity,
    trace_id: str,
    request_id: str,
) -> ImageGenerationCreateCommand:
    """Construct the application command for ``/v1/image/generations``.

    Generation calls do not need a route-level ``capability``
    override; the application service routes through the
    provider's ``image_generation`` capability by default.

    ``billing_identity`` is the P1.5 caller identity triple
    (``user_uuid`` / ``company_uuid`` / ``caller_service``) parsed
    upstream by
    :func:`app.api.dependencies.request_identity.get_billing_identity`.
    The projection forwards it verbatim onto the command so the
    application service / repository never has to know about HTTP
    headers.
    """
    return _base_command(
        request=request,
        billing_identity=billing_identity,
        trace_id=trace_id,
        request_id=request_id,
        capability=None,
    )


def command_from_edit_request(
    *,
    request: ImageGenerationRequest,
    billing_identity: BillingIdentity,
    trace_id: str,
    request_id: str,
) -> ImageGenerationCreateCommand:
    """Construct the application command for ``/v1/image/edits``.

    Edit calls MUST carry ``capability=IMAGE_EDIT`` so the application
    service routes through the provider's ``image_edit`` capability
    instead of generation (Azure adapter dispatch reads
    ``RelayContext.capability``).

    Identity propagation matches
    :func:`command_from_generation_request` so the two routes cannot
    drift on which billing fields they forward.
    """
    return _base_command(
        request=request,
        billing_identity=billing_identity,
        trace_id=trace_id,
        request_id=request_id,
        capability=RouteCapabilityEnum.IMAGE_EDIT,
    )


def _base_command(
    *,
    request: ImageGenerationRequest,
    billing_identity: BillingIdentity,
    trace_id: str,
    request_id: str,
    capability: RouteCapabilityEnum | None,
) -> ImageGenerationCreateCommand:
    """Build the command shared between generations and edits.

    The wire-facing ``request`` is copied verbatim into the command;
    any new field MUST be forwarded here so both routes pick it up at
    the same time. The P1.5 :class:`BillingIdentity` value object is
    the **single source** of caller identity on the command;
    ``request.user`` (OpenAI-compatible end-user opaque string) is
    preserved separately and intentionally does NOT influence the
    audit identity.
    """
    kwargs: dict[str, object] = {
        "trace_id": trace_id,
        "request_id": request_id,
        "model_id": request.model,
        "prompt": request.prompt,
        "billing_identity": billing_identity,
        "image_urls": list(request.image_urls),
        "aspect_ratio": request.aspect_ratio,
        "size": request.size,
        "quality": request.quality,
        "background": request.background,
        "output_format": request.output_format,
        "mode": request.mode,
        "n": request.n,
        "response_format": request.response_format,
        "normalize_to_oss": request.normalize_to_oss,
        "extra": dict(request.extra),
        "user": request.user,
    }
    if capability is not None:
        kwargs["capability"] = capability
    return ImageGenerationCreateCommand(**kwargs)  # type: ignore[arg-type]


def response_from_result(
    *,
    result: ImageGenerationResult,
    request: ImageGenerationRequest,
    trace_id: str,
    request_id: str,
) -> ImageGenerationResponse:
    """Project the application result into the wire response.

    The ``model`` field echoes the client-supplied slug so callers see
    the identifier they sent regardless of provider-side rewrites; the
    fallback ``ImageUsage`` mirrors the pre-P1-2 contract for the
    "service returned no usage" case (only happens in the logging-only
    test path; production providers always populate usage).
    """
    usage = result.usage or ImageUsage(
        n_images=len(result.images),
        aspect_ratio=request.aspect_ratio,
        size=request.size,
        quality=request.quality,
    )
    return ImageGenerationResponse(
        trace_id=trace_id,
        request_id=request_id,
        created=result.created,
        model=request.model,
        provider=result.provider,
        images=[
            ImageItemResponse(
                url=item.url,
                b64_json=item.b64_json,
                thumbnail_url=item.thumbnail_url,
                revised_prompt=item.revised_prompt,
            )
            for item in result.images
        ],
        usage=ImageUsageResponse(
            n_images=usage.n_images,
            aspect_ratio=usage.aspect_ratio,
            size=usage.size,
            quality=usage.quality,
            input_tokens=usage.input_tokens,
            output_tokens=usage.output_tokens,
            total_tokens=usage.total_tokens,
            input_tokens_details=usage.input_tokens_details,
            output_tokens_details=usage.output_tokens_details,
            raw_usage=usage.raw_usage,
        ),
        record_id=result.record_id,
        pricing=_pricing_response(result.pricing),
    )


def _pricing_side_response(
    side: ImagePricingSide | None,
) -> ImagePricingSideResponse | None:
    """Project one billing side onto the response schema.

    Returns ``None`` when the side carries no amount; ``Decimal("0")``
    is preserved as a populated ``amount`` so callers can distinguish
    "free call" from "not billed".
    """
    if side is None or side.amount is None:
        return None
    return ImagePricingSideResponse(
        amount=str(side.amount),
        currency=side.currency,
        pricing_id=side.pricing_id,
        amount_unit="major",
    )


def _pricing_response(pricing: ImagePricing | None) -> ImagePricingResponse | None:
    """Project the domain ``ImagePricing`` onto the API response shape.

    Shared by ``/v1/image/generations`` and ``/v1/image/edits`` so the
    two routes cannot drift in field mapping or unit conversion.
    Returns ``None`` when the application service produced no pricing
    (logging-only repository, calculator not wired, failure path).
    """
    if pricing is None:
        return None
    return ImagePricingResponse(
        user_ledger=_pricing_side_response(pricing.user_ledger),
        ledger_amount=_pricing_side_response(pricing.ledger_amount),
        billing_track=pricing.billing_track,
    )


__all__ = [
    "command_from_edit_request",
    "command_from_generation_request",
    "response_from_result",
]
