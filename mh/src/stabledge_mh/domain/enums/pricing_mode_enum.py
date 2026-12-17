"""User-facing pricing modes stored in SQL ``pricing.pricing_mode``."""

from enum import Enum


class PricingModeEnum(str, Enum):
    PER_TOKEN = "per_token"
    PER_IMAGE = "per_image"
    PER_SECOND = "per_second"
    PER_REQUEST = "per_request"


def parse_pricing_mode(value: str | None) -> "PricingModeEnum | None":
    """Return :class:`PricingModeEnum` or ``None`` for unknown values.

    Hub callers ``MUST`` use this helper instead of constructing the
    enum directly (``PricingModeEnum(value)``). Direct construction
    raises :class:`ValueError` for unrecognised SQL values, which
    bypasses the calculator's "unknown mode -> unbillable" branch and
    crashes the caller with a 500. The parser returns ``None`` for
    every input the enum cannot represent (``None``, empty string,
    unknown literal) so the calculator can fold the affected user
    side to ``amount=None`` and stamp
    :data:`UNBILLABLE_REASON_UNKNOWN_PRICING_MODE` on the snapshot.

    Returning ``None`` for the empty string is deliberate: SQL stores
    ``pricing.pricing_mode NOT NULL`` but historical migrations have
    occasionally written an empty placeholder for rule drafts, and the
    safest treatment is "unknown" instead of an exception.
    """
    if not value:
        return None
    try:
        return PricingModeEnum(value)
    except ValueError:
        return None
