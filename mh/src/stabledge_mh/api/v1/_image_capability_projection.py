"""Shared DTO -> Pydantic projection for image capability pricing summaries.

Before P1-2 review rectification, the pricing summary projection lived
twice -- once in :mod:`app.api.v1.image` (for ``GET /v1/image/models``)
and once in :mod:`app.api.v1.image_capability` (for
``GET /v1/image/capability*``). The two copies routinely drifted: both
had the same ``_decimal_to_string`` helper and the same DTO -> response
mapping, but with slightly different docstrings and private names.

This module is now the single source of truth for the pricing summary
projection so the catalog router and the capability router cannot
diverge on:

* ``Decimal`` -> stable string conversion for major-unit amounts.
* The ``None`` semantics that distinguish "no published rate" from
  "billed at zero".
* The way ``dimension_multipliers`` is copied (callers must not be
  able to mutate the DTO-owned dict).

The helpers do **not** access repositories / application services.
They are pure projections that consume the application-layer DTO and
emit the wire-facing Pydantic response, mirroring the role of
:mod:`app.api.v1._image_response_projection` for generation / edit
results.
"""

from __future__ import annotations

from decimal import Decimal

from stabledge_mh.api.schemas.response import ImageCapabilityPricingResponse
from stabledge_mh.application.dto.image_capability import ImageCapabilityPricingSummaryDTO


def _decimal_to_string(value: Decimal | None) -> str | None:
    """Return ``Decimal`` as a stable, lossless string or ``None``.

    Returning ``str`` (instead of ``float``) preserves the precision
    the pricing calculator already relies on. ``None`` is preserved
    so callers can distinguish "rate not declared" from "rate is 0".
    """
    if value is None:
        return None
    return str(value)


def pricing_summary_to_response(
    dto: ImageCapabilityPricingSummaryDTO | None,
) -> ImageCapabilityPricingResponse | None:
    """Project the application pricing summary DTO into the response schema.

    Shared by ``/v1/image/models`` and ``/v1/image/capability*`` so the
    two surfaces cannot drift in decimal -> string conversion, the
    ``None`` semantics, or the ``dimension_multipliers`` copy.

    Returns ``None`` verbatim so the wire surface keeps "no published
    rate" distinguishable from "billed at zero".
    """
    if dto is None:
        return None
    return ImageCapabilityPricingResponse(
        price_per_image=_decimal_to_string(dto.price_per_image),
        currency=dto.currency,
        dimension_multipliers=dict(dto.dimension_multipliers),
        pricing_mode=dto.pricing_mode,
        price_per_million_input_tokens=_decimal_to_string(dto.price_per_million_input_tokens),
        price_per_million_image_input_tokens=_decimal_to_string(
            dto.price_per_million_image_input_tokens
        ),
        price_per_million_cache_read_input_tokens=_decimal_to_string(
            dto.price_per_million_cache_read_input_tokens
        ),
        price_per_million_output_tokens=_decimal_to_string(dto.price_per_million_output_tokens),
        price_per_million_thoughts_tokens=_decimal_to_string(dto.price_per_million_thoughts_tokens),
        fallback_price_per_image=_decimal_to_string(dto.fallback_price_per_image),
        tokens_multiplier=_decimal_to_string(dto.tokens_multiplier),
        price_per_million_text_output_tokens=_decimal_to_string(
            dto.price_per_million_text_output_tokens
        ),
    )


__all__ = ["pricing_summary_to_response"]
