"""``/v1/usage/*``: local usage ledger queries (§3.5).

Reads accept either token; ``DELETE /v1/usage/records`` needs the config
token (enforced by :mod:`app.lite.guard`).
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response

from stabledge_mh.lite.constants import (
    LITE_USAGE_PREFIX,
    LITE_USAGE_QUERY_INVALID,
    MODALITIES,
    USAGE_RECORDS_DEFAULT_LIMIT,
    USAGE_RECORDS_MAX_LIMIT,
)
from stabledge_mh.lite.errors import LiteHttpError
from stabledge_mh.lite.runtime import LiteRuntime, get_lite_runtime
from stabledge_mh.lite.usage_store import (
    UsageFilter,
    UsageQueryError,
    parse_group_by,
    parse_time_bound,
)

router = APIRouter(prefix=LITE_USAGE_PREFIX, tags=["lite-usage"])

_DEFAULT_SUMMARY_TZ = "UTC"
_EXPORT_FORMAT_CSV = "csv"
_EXPORT_FILE_NAME = "usage_records.csv"
_PRICING_STATUSES = frozenset({"priced", "unpriced"})


def _query_error(exc: UsageQueryError) -> LiteHttpError:
    return LiteHttpError(
        422,
        LITE_USAGE_QUERY_INVALID,
        str(exc),
        {"errors": [{"path": exc.path, "message": str(exc), "rule": "format"}]},
    )


def _filter(
    created_from: str | None = Query(default=None, alias="from"),
    created_to: str | None = Query(default=None, alias="to"),
    model_id: str | None = Query(default=None, max_length=100),
    modality: str | None = Query(default=None),
    conversation_id: str | None = Query(default=None, max_length=128),
    purpose: str | None = Query(default=None, max_length=128),
    pricing_status: str | None = Query(default=None),
) -> UsageFilter:
    try:
        if modality is not None and modality not in MODALITIES:
            raise UsageQueryError("/query/modality", f"must be one of {sorted(MODALITIES)}")
        if pricing_status is not None and pricing_status not in _PRICING_STATUSES:
            raise UsageQueryError("/query/pricing_status", "must be priced or unpriced")
        return UsageFilter(
            created_from=parse_time_bound(created_from, "/query/from", end=False),
            created_to=parse_time_bound(created_to, "/query/to", end=True),
            model_id=model_id,
            modality=modality,
            conversation_id=conversation_id,
            purpose=purpose,
            pricing_status=pricing_status,
        )
    except UsageQueryError as exc:
        raise _query_error(exc) from exc


@router.get("/records")
async def usage_records(
    usage_filter: UsageFilter = Depends(_filter),
    cursor: str | None = Query(default=None, max_length=512),
    limit: int = Query(default=USAGE_RECORDS_DEFAULT_LIMIT, ge=1, le=USAGE_RECORDS_MAX_LIMIT),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    try:
        items, next_cursor = await runtime.usage_store.list_records(
            usage_filter, cursor=cursor, limit=limit
        )
    except UsageQueryError as exc:
        raise _query_error(exc) from exc
    return {"items": items, "next_cursor": next_cursor}


@router.get("/summary")
async def usage_summary(
    usage_filter: UsageFilter = Depends(_filter),
    group_by: str | None = Query(default=None, max_length=64),
    tz: str = Query(default=_DEFAULT_SUMMARY_TZ, max_length=64),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    try:
        groups = await runtime.usage_store.summary(
            usage_filter, group_by=parse_group_by(group_by), tz_name=tz
        )
    except UsageQueryError as exc:
        raise _query_error(exc) from exc
    return {"groups": groups}


@router.get("/export")
async def usage_export(
    usage_filter: UsageFilter = Depends(_filter),
    export_format: str = Query(default=_EXPORT_FORMAT_CSV, alias="format"),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> Response:
    if export_format != _EXPORT_FORMAT_CSV:
        raise _query_error(UsageQueryError("/query/format", "only csv is supported"))
    body = await runtime.usage_store.export_csv(usage_filter)
    return Response(
        content=body.encode("utf-8-sig"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{_EXPORT_FILE_NAME}"'},
    )


@router.delete("/records")
async def usage_delete(
    before: str | None = Query(default=None),
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    try:
        cutoff = parse_time_bound(before, "/query/before", end=False)
    except UsageQueryError as exc:
        raise _query_error(exc) from exc
    deleted = await runtime.usage_store.delete_before(cutoff)
    return {"deleted": deleted}


__all__ = ["router"]
