"""Per-service OSS bucket role (primary vs fallback).

Within one service slice the Failover decorator tries ``PRIMARY``
buckets before ``FALLBACK`` buckets. ``OssBucketRoleEnum`` is the
only place where the role string literals are allowed; both the YAML
loader and the failover candidate-order helper read this enum so a
typo (``"premary"``) fails fast at load time rather than producing
mysterious "no candidate bucket available" errors at request time.

Relation to the rest of the OSS stack:

* YAML loader: ``buckets[].role`` is mapped to a member of this enum;
  unknown values fail fast.
* Failover decorator: ``_candidate_order`` iterates
  ``primaries`` then ``fallbacks`` from the sliced bucket set; the
  enum is consulted nowhere else, only the pre-grouped lists.
* Validators: the schema validator asserts that at least one
  ``(service, role=PRIMARY, enabled=True)`` entry exists per declared
  service so a service can never be "all fallback".

Not the place for:

* Weight or selection policy — those live on the bucket DTO.
* Health state — that lives in the circuit breaker.
"""

from __future__ import annotations

from enum import Enum


class OssBucketRoleEnum(str, Enum):
    """Closed set of role identifiers for one bucket.

    ``PRIMARY``: tried first within its service slice.
    ``FALLBACK``: tried only when every primary is unavailable
    (circuit-breaker Open / max_attempts not yet exhausted).
    """

    PRIMARY = "primary"
    FALLBACK = "fallback"


__all__ = ["OssBucketRoleEnum"]
