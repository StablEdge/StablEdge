"""AgentBackend quota settlement 的严格校验边界。

Sidecar 只校验并原样中继，不决定 reserve/commit/release，也不推断终态。
"""

from __future__ import annotations

from typing import Any, cast
from uuid import UUID

from .generated_settlement import SCHEMA_VERSION, QuotaSettlement, QuotaSettlementState

_FIELDS = {
    "schema_version",
    "request_id",
    "state",
    "reservation_id",
    "actual_units",
    "snapshot_revision",
    "error_code",
}


def validate_quota_settlement(raw: Any, expected_request_id: str | None) -> QuotaSettlement:
    if not isinstance(raw, dict) or set(raw) != _FIELDS:
        raise ValueError("QUOTA_SETTLEMENT_INVALID: settlement fields do not match schema")
    if raw.get("schema_version") != SCHEMA_VERSION:
        raise ValueError("QUOTA_SETTLEMENT_INVALID: unsupported schema version")

    request_id = raw.get("request_id")
    try:
        canonical_request_id = str(UUID(request_id))
    except (TypeError, ValueError, AttributeError) as exc:
        raise ValueError("QUOTA_SETTLEMENT_INVALID: request_id must be UUID") from exc
    if request_id != canonical_request_id:
        raise ValueError("QUOTA_SETTLEMENT_INVALID: request_id must be canonical UUID")
    if expected_request_id is not None and request_id != expected_request_id:
        raise ValueError("QUOTA_REQUEST_MISMATCH: settlement request_id does not match invocation")

    try:
        state = QuotaSettlementState(raw.get("state"))
    except (TypeError, ValueError) as exc:
        raise ValueError("QUOTA_SETTLEMENT_INVALID: unsupported state") from exc
    reservation_id = raw.get("reservation_id")
    actual_units = raw.get("actual_units")
    snapshot_revision = raw.get("snapshot_revision")
    error_code = raw.get("error_code")
    reservation_present = isinstance(reservation_id, str) and bool(reservation_id.strip())
    reservation_valid = reservation_id is None or reservation_present
    error_present = isinstance(error_code, str) and bool(error_code.strip())
    if not isinstance(snapshot_revision, str) or not snapshot_revision.strip():
        raise ValueError("QUOTA_SETTLEMENT_INVALID: snapshot_revision is required")
    if actual_units is not None and (
        isinstance(actual_units, bool) or not isinstance(actual_units, int) or actual_units < 1
    ):
        raise ValueError("QUOTA_SETTLEMENT_INVALID: actual_units must be a positive integer")

    valid = {
        QuotaSettlementState.RESERVED: reservation_present and actual_units is None and error_code is None,
        QuotaSettlementState.COMMITTED: reservation_present and actual_units is not None and error_code is None,
        QuotaSettlementState.RELEASED: reservation_present and actual_units is None and error_code is None,
        QuotaSettlementState.FAILED: reservation_valid and actual_units is None and error_present,
    }[state]
    if not valid:
        raise ValueError("QUOTA_SETTLEMENT_INVALID: fields do not match state")
    if reservation_id is not None and not isinstance(reservation_id, str):
        raise ValueError("QUOTA_SETTLEMENT_INVALID: reservation_id must be string or null")
    if error_code is not None and not isinstance(error_code, str):
        raise ValueError("QUOTA_SETTLEMENT_INVALID: error_code must be string or null")
    return cast(QuotaSettlement, dict(raw))
