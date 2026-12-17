"""Resolve hub ``quality`` field to the value sent upstream.

Implements this decision table:

+----------------------------+---------------------------------------+----------------------------------------+
| caller-supplied ``quality`` | model ``constraints.quality_levels``  | adapter behaviour                      |
+============================+=======================================+========================================+
| ``none``                   | / (any)                               | use ``default_params.quality`` if it   |
|                            |                                       | is one of low/medium/high; otherwise   |
|                            |                                       | drop the field (return ``None``)       |
+----------------------------+---------------------------------------+----------------------------------------+
| ``low`` / ``medium`` /     | contains the value                    | forward the caller value verbatim      |
| ``high``                   |                                       |                                        |
+----------------------------+---------------------------------------+----------------------------------------+
| ``low`` / ``medium`` /     | does not contain the value            | drop the field (return ``None``).      |
| ``high``                   | (typical: ``[none]``)                 | Equivalent to caller sending ``none``. |
|                            |                                       | Avoids the upstream returning 422 for  |
|                            |                                       | unsupported quality enums.             |
+----------------------------+---------------------------------------+----------------------------------------+

The resolver intentionally does **not** raise: an unknown / mistyped
``request.quality`` is treated identically to ``none`` so a bad caller
value never blocks the upstream call. Adapters call this helper from
their request builders and only emit the upstream ``quality`` field when
the resolver returns a string.
"""

from __future__ import annotations

from typing import Any, Mapping, Sequence

_REAL_LEVELS: frozenset[str] = frozenset({"low", "medium", "high"})
_NONE_TOKEN: str = "none"


def resolve_quality_for_upstream(
    *,
    request_quality: str | None,
    default_params: Mapping[str, Any] | None,
    quality_levels: Sequence[str] | None,
) -> str | None:
    """Return the ``quality`` value to forward upstream, or ``None``.

    :param request_quality: hub-side ``ImageGenerationRequest.quality``
        as received from the caller; may be uppercase / whitespace /
        an unknown enum value (treated as ``none``).
    :param default_params: yaml ``default_params`` for this model; only
        the ``quality`` key is read.
    :param quality_levels: yaml ``constraints.quality_levels`` for this
        model. ``None`` is treated identically to ``[]``: a model whose
        yaml does not declare quality_levels is assumed not to consume
        the field upstream.

    :return: forward value (``low``/``medium``/``high``) or ``None`` to
        signal "drop the field" (the adapter must not write the upstream
        ``quality`` slot).
    """
    request_norm = (request_quality or "").strip().lower()
    levels_norm = {
        level.strip().lower() for level in (quality_levels or []) if isinstance(level, str)
    }

    if request_norm in _REAL_LEVELS and request_norm in levels_norm:
        return request_norm

    # Caller passed ``none``, an unknown value, or a real level the model
    # does not declare in ``quality_levels``. Fall back to the model's
    # yaml ``default_params.quality`` when it is a real level; otherwise
    # drop the field entirely.
    default_quality = (default_params or {}).get("quality")
    if isinstance(default_quality, str):
        default_norm = default_quality.strip().lower()
        if default_norm in _REAL_LEVELS:
            return default_norm
    return None
