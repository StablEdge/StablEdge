"""``usage_record`` ledger: writes from the text services, reads for ``/v1/usage/*`` (§3.5).

LLM calls are priced from the model's own ``pricing`` when written
(:mod:`app.lite.text_billing`): ``pricing_*`` / ``amount`` /
``price_snapshot`` without a schema change. A model without a usable price
stays ``unpriced``; rows written before pricing existed are never re-priced.
The tier and off-peak band live in ``price_snapshot`` and are also returned
flat as ``band_id`` / ``time_band_id`` by records and the export.
``total_tokens`` (Me P-030) counts every token once, computed when written by
the billing rules (input with or without cache depends on the upstream); rows
written before the column existed read back as ``input + output``.
``cache_reported`` (1 / 0, NULL = unknown or written before the column)
says whether the upstream usage carried a cache field; ``model_display_name`` /
``provider_display_name`` keep the names at write time. The summary adds
``cache_reported_calls``, ``cache_basis_tokens`` (total - output) and
``cache_read_reported_tokens``, both over the reporting rows only (hit rate =
read / basis), and, per model / provider group, the latest recorded name.
A failed attempt of a call is written with ``outcome=error``; ``unpriced_calls``
counts successful calls only.
``config_revision`` is the config ``active_revision`` the row was written
under (the pinned one when the call carried an expected revision);
``upstream_attempts`` counts the upstream HTTP requests the call had sent when
the text row was written (SDK retries and key switches included; NULL = not
counted, e.g. outside the Me component or a task row).
Request and response bodies are never stored.
"""

from __future__ import annotations

import base64
import binascii
import csv
import io
import json
import sqlite3
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from stabledge_mh.application.services.text_usage_billing import (
    USAGE_EXTRA_KEY_ERROR_CODE,
    USAGE_EXTRA_KEY_OUTCOME,
    USAGE_OUTCOME_FAILED,
)
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.config_store import ConfigStore
from stabledge_mh.lite.constants import (
    PRICING_STATUS_PRICED,
    PRICING_STATUS_UNPRICED,
    USAGE_EXPORT_MAX_ROWS,
    USAGE_OUTCOME_ERROR,
    USAGE_OUTCOME_SUCCESS,
)
from stabledge_mh.lite.core_db import CoreDatabase
from stabledge_mh.lite.text_billing import (
    PRICING_SOURCE_CONFIG,
    SNAPSHOT_BAND_ID,
    SNAPSHOT_TIME_BAND_ID,
    BillableTokens,
    charge_for_record,
    decimal_text,
)
from stabledge_mh.lite.usage_context import current_attempt_counter, current_usage_context
from stabledge_mh.services.cache_usage import USAGE_KEY_CACHE_REPORTED
from stabledge_mh.services.text_pricing_calculator import llm_raw_usage_token_columns

logger = get_logger("model_hub.lite.usage")

USAGE_COLUMNS: tuple[str, ...] = (
    "id",
    "created_at",
    "request_id",
    "trace_id",
    "modality",
    "endpoint",
    "model_id",
    "provider_id",
    "conversation_id",
    "purpose",
    "input_tokens",
    "output_tokens",
    "reasoning_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
    "cache_creation_1h_input_tokens",
    "total_tokens",
    "quantity",
    "quantity_unit",
    "pricing_status",
    "pricing_source",
    "currency",
    "amount",
    "price_snapshot",
    "partial",
    "outcome",
    "error_code",
    "duration_ms",
    "cache_reported",
    "model_display_name",
    "provider_display_name",
    "config_revision",
    "upstream_attempts",
)
# Read from ``price_snapshot`` and returned as top-level fields.
USAGE_SNAPSHOT_FIELDS: tuple[str, ...] = (SNAPSHOT_BAND_ID, SNAPSHOT_TIME_BAND_ID)
_TOKEN_COLUMNS: tuple[str, ...] = (
    "input_tokens",
    "output_tokens",
    "reasoning_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
    "cache_creation_1h_input_tokens",
)
# Added after release (core_db ``_ADDITIVE_COLUMNS``); NULL = row written before = 0.
_ADDED_TOKEN_COLUMNS: frozenset[str] = frozenset({"cache_creation_1h_input_tokens"})
GROUP_BY_FIELDS: dict[str, str] = {
    "day": "created_at",
    "model": "model_id",
    "provider": "provider_id",
    "conversation": "conversation_id",
    "purpose": "purpose",
}
_GROUP_BY_MAX = 2
# Group key -> (id column, recorded-name column, summary field).
_GROUP_NAME_FIELDS: dict[str, tuple[str, str, str]] = {
    "model": ("model_id", "model_display_name", "display_name"),
    "provider": ("provider_id", "provider_display_name", "provider_display_name"),
}


class UsageQueryError(ValueError):
    """Bad query parameter; ``path`` is the JSON Pointer (``/query/from``)."""

    def __init__(self, path: str, message: str) -> None:
        super().__init__(message)
        self.path = path


def utc_timestamp(moment: datetime | None = None) -> str:
    """``2026-12-08T03:04:05.678Z``: fixed width so text order equals time order."""
    value = (moment or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return value.strftime("%Y-%m-%dT%H:%M:%S.") + f"{value.microsecond // 1000:03d}Z"


def parse_time_bound(raw: str | None, path: str, *, end: bool) -> str | None:
    """Accept ``YYYY-MM-DD`` (whole day, UTC) or an ISO 8601 datetime with offset."""
    if raw is None or raw == "":
        return None
    text = raw.strip()
    try:
        if len(text) == 10:
            day = date.fromisoformat(text)
            moment = datetime.combine(day, time.min, tzinfo=timezone.utc)
            if end:
                moment += timedelta(days=1)
            return utc_timestamp(moment)
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise UsageQueryError(path, "must be YYYY-MM-DD or an ISO 8601 datetime") from exc
    if moment.tzinfo is None:
        raise UsageQueryError(path, "datetime must carry a UTC offset")
    return utc_timestamp(moment)


@dataclass(frozen=True, slots=True)
class UsageFilter:
    created_from: str | None = None
    created_to: str | None = None
    model_id: str | None = None
    modality: str | None = None
    conversation_id: str | None = None
    purpose: str | None = None
    pricing_status: str | None = None

    def where(self) -> tuple[str, list[Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if self.created_from is not None:
            clauses.append("created_at >= ?")
            params.append(self.created_from)
        if self.created_to is not None:
            clauses.append("created_at < ?")
            params.append(self.created_to)
        for column in ("model_id", "modality", "conversation_id", "purpose", "pricing_status"):
            value = getattr(self, column)
            if value is not None:
                clauses.append(f"{column} = ?")
                params.append(value)
        return (" AND ".join(clauses) or "1=1"), params


@dataclass(slots=True)
class UsageRow:
    modality: str
    endpoint: str
    model_id: str
    outcome: str
    id: str = field(default_factory=lambda: f"ur_{uuid.uuid4().hex}")
    created_at: str = field(default_factory=utc_timestamp)
    request_id: str | None = None
    trace_id: str | None = None
    provider_id: str | None = None
    conversation_id: str | None = None
    purpose: str | None = None
    input_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    cache_creation_input_tokens: int = 0
    cache_read_input_tokens: int = 0
    # Part of ``cache_creation_input_tokens`` written with the 1h duration.
    cache_creation_1h_input_tokens: int = 0
    total_tokens: int | None = None
    quantity: str | None = None
    quantity_unit: str | None = None
    pricing_status: str = PRICING_STATUS_UNPRICED
    pricing_source: str | None = None
    currency: str | None = None
    amount: str | None = None
    price_snapshot: str | None = None
    partial: int = 0
    error_code: str | None = None
    duration_ms: int | None = None
    # None = the writer could not tell.
    cache_reported: int | None = None
    # Filled by :meth:`UsageStore.insert` from the config when left None.
    model_display_name: str | None = None
    provider_display_name: str | None = None
    # Filled by :meth:`UsageStore.insert` from the config when left None.
    config_revision: str | None = None
    # Text rows only (see the module docstring).
    upstream_attempts: int | None = None


def _encode_cursor(created_at: str, row_id: str) -> str:
    raw = f"{created_at}|{row_id}".encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _decode_cursor(cursor: str) -> tuple[str, str]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        created_at, row_id = base64.urlsafe_b64decode(padded).decode("utf-8").split("|", 1)
    except (binascii.Error, UnicodeDecodeError, ValueError) as exc:
        raise UsageQueryError("/query/cursor", "invalid cursor") from exc
    return created_at, row_id


def _row_dict(row: sqlite3.Row) -> dict[str, Any]:
    item = {column: _column_value(row, column) for column in USAGE_COLUMNS}
    item["partial"] = bool(item["partial"])
    snapshot = item.get("price_snapshot")
    item["price_snapshot"] = json.loads(snapshot) if snapshot else None
    item.update(_snapshot_fields(item["price_snapshot"]))
    return item


def _column_value(row: sqlite3.Row, column: str) -> Any:
    """Stored value, with the defaults for columns a row may predate."""
    if column == "total_tokens":
        return _total_tokens(row)
    if column in _ADDED_TOKEN_COLUMNS:
        return int(row[column] or 0)
    return row[column]


def _total_tokens(row: sqlite3.Row) -> int:
    """The stored total, or ``input + output`` for a row written before the column."""
    stored = row["total_tokens"]
    if stored is not None:
        return int(stored)
    return int(row["input_tokens"] or 0) + int(row["output_tokens"] or 0)


def _snapshot_fields(snapshot: Any) -> dict[str, Any]:
    source = snapshot if isinstance(snapshot, dict) else {}
    return {name: source.get(name) for name in USAGE_SNAPSHOT_FIELDS}


def _stored_snapshot(raw: Any) -> Any:
    try:
        return json.loads(raw) if raw else None
    except ValueError:
        return None


class UsageStore:
    def __init__(self, db: CoreDatabase, config_store: ConfigStore | None = None) -> None:
        self._db = db
        # Source of the display names recorded with each row (optional).
        self._config_store = config_store

    async def insert(self, row: UsageRow) -> None:
        self._fill_display_names(row)
        values = asdict(row)
        placeholders = ", ".join("?" for _ in USAGE_COLUMNS)
        sql = f"INSERT INTO usage_record ({', '.join(USAGE_COLUMNS)}) VALUES ({placeholders})"
        params = [values[column] for column in USAGE_COLUMNS]
        await self._db.run(lambda conn: conn.execute(sql, params))

    def _fill_display_names(self, row: UsageRow) -> None:
        """Names (and the config revision) as configured when the row is written.

        Empty names stay NULL. A model without ``display_name`` records its
        ``provider_model_name`` (Me turns it into a readable name the way its
        model list does).
        """
        if self._config_store is None:
            return
        snapshot = self._config_store.snapshot()
        config = snapshot.config
        if row.config_revision is None:
            row.config_revision = snapshot.active_revision
        if row.model_display_name is None:
            model = config.model(row.model_id)
            if model is not None:
                upstream_name = model.config.get("provider_model_name")
                if model.display_name:
                    row.model_display_name = model.display_name
                elif isinstance(upstream_name, str) and upstream_name:
                    row.model_display_name = upstream_name
        if row.provider_display_name is None and row.provider_id:
            provider = config.provider(row.provider_id)
            if provider is not None and provider.name:
                row.provider_display_name = provider.name

    async def list_records(
        self, usage_filter: UsageFilter, *, cursor: str | None, limit: int
    ) -> tuple[list[dict[str, Any]], str | None]:
        where, params = usage_filter.where()
        if cursor:
            created_at, row_id = _decode_cursor(cursor)
            where += " AND (created_at < ? OR (created_at = ? AND id < ?))"
            params += [created_at, created_at, row_id]
        sql = (
            f"SELECT {', '.join(USAGE_COLUMNS)} FROM usage_record WHERE {where} "
            "ORDER BY created_at DESC, id DESC LIMIT ?"
        )
        rows = await self._db.run(lambda conn: conn.execute(sql, [*params, limit + 1]).fetchall())
        items = [_row_dict(row) for row in rows[:limit]]
        next_cursor = None
        if len(rows) > limit and items:
            next_cursor = _encode_cursor(items[-1]["created_at"], items[-1]["id"])
        return items, next_cursor

    async def export_csv(self, usage_filter: UsageFilter) -> str:
        where, params = usage_filter.where()
        sql = (
            f"SELECT {', '.join(USAGE_COLUMNS)} FROM usage_record WHERE {where} "
            "ORDER BY created_at DESC, id DESC LIMIT ?"
        )
        rows = await self._db.run(
            lambda conn: conn.execute(sql, [*params, USAGE_EXPORT_MAX_ROWS]).fetchall()
        )
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        writer.writerow((*USAGE_COLUMNS, *USAGE_SNAPSHOT_FIELDS))
        for row in rows:
            flat = _snapshot_fields(_stored_snapshot(row["price_snapshot"]))
            values = [_column_value(row, column) for column in USAGE_COLUMNS]
            values += [flat[name] for name in USAGE_SNAPSHOT_FIELDS]
            writer.writerow(["" if value is None else value for value in values])
        return buffer.getvalue()

    async def summary(
        self, usage_filter: UsageFilter, *, group_by: list[str], tz_name: str
    ) -> list[dict[str, Any]]:
        zone = _zone(tz_name)
        where, params = usage_filter.where()
        sql, select_params = _summary_sql(group_by, where)
        rows = await self._db.run(
            lambda conn: conn.execute(sql, [*select_params, *params]).fetchall()
        )
        groups = _aggregate(rows, group_by, zone)
        for name in group_by:
            spec = _GROUP_NAME_FIELDS.get(name)
            if spec is None:
                continue
            id_column, name_column, field_name = spec
            names = await self._latest_names(id_column, name_column, where, params)
            for group in groups:
                group[field_name] = names.get(group["key"][name])
        return groups

    async def _latest_names(
        self, id_column: str, name_column: str, where: str, params: list[Any]
    ) -> dict[str, str]:
        """Latest non-empty recorded name per id within the filter.

        SQLite takes bare columns from the row holding ``MAX()``, so one pass
        returns the newest name; renames show the current one in every group.
        """
        sql = (
            f"SELECT {id_column} AS id, {name_column} AS name, MAX(created_at) "
            f"FROM usage_record WHERE {where} AND {name_column} IS NOT NULL "
            f"AND {name_column} <> '' GROUP BY {id_column}"
        )
        rows = await self._db.run(lambda conn: conn.execute(sql, params).fetchall())
        return {str(row["id"]): str(row["name"]) for row in rows if row["id"] is not None}

    async def delete_before(self, before: str | None) -> int:
        if before is None:
            cursor = await self._db.run(lambda conn: conn.execute("DELETE FROM usage_record"))
        else:
            cursor = await self._db.run(
                lambda conn: conn.execute("DELETE FROM usage_record WHERE created_at < ?", [before])
            )
        return int(cursor.rowcount)

    async def purge_older_than(self, days: int) -> int:
        cutoff = utc_timestamp(datetime.now(timezone.utc) - timedelta(days=days))
        return await self.delete_before(cutoff)


def parse_group_by(raw: str | None) -> list[str]:
    if not raw:
        return ["day"]
    keys = [part.strip() for part in raw.split(",") if part.strip()]
    if not keys or len(keys) > _GROUP_BY_MAX or len(set(keys)) != len(keys):
        raise UsageQueryError("/query/group_by", "give one or two distinct group keys")
    for key in keys:
        if key not in GROUP_BY_FIELDS:
            raise UsageQueryError("/query/group_by", f"must be among {sorted(GROUP_BY_FIELDS)}")
    return keys


def _zone(tz_name: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise UsageQueryError("/query/tz", "unknown IANA time zone") from exc


# Me P-030 (365-day heat map): SQLite pre-aggregates into UTC quarter-hour
# buckets, so a year of heavy use is at most ~35k bucket rows instead of every
# call; Python then maps each bucket to its local day. Quarter hours, because
# offsets such as +05:30 / +05:45 are not whole hours. ``created_at`` is always
# :func:`utc_timestamp` text (``YYYY-MM-DDTHH:MM...Z``).
_QUARTER_BUCKET_SQL = (
    "substr(created_at, 1, 13) || ':' || "
    "CAST(CAST(substr(created_at, 15, 2) AS INTEGER) / 15 AS TEXT)"
)
_BUCKET = "bucket"


def _summary_sql(group_by: list[str], where: str) -> tuple[str, list[Any]]:
    """One row per (quarter-hour bucket if grouped by day, other group columns, currency).

    Amounts stay decimal text joined by commas; Python adds them as
    :class:`Decimal`, so no float ever touches money.
    """
    keys = [_QUARTER_BUCKET_SQL if name == "day" else GROUP_BY_FIELDS[name] for name in group_by]
    aliases = [f"g{index}" for index in range(len(keys))]
    token_sums = [f"SUM({column}) AS {column}" for column in _TOKEN_COLUMNS]
    select = [
        *(f"{key} AS {alias}" for key, alias in zip(keys, aliases, strict=True)),
        "currency",
        "COUNT(*) AS calls",
        "SUM(outcome = ?) AS errors",
        "SUM(pricing_status = ? AND outcome = ?) AS unpriced_calls",
        *token_sums,
        "SUM(COALESCE(total_tokens, input_tokens + output_tokens)) AS total_tokens",
        # Hit rate = cache_read_reported_tokens / cache_basis_tokens, both
        # over the rows whose upstream reported cache (older rows are NULL).
        "SUM(cache_reported = 1) AS cache_reported_calls",
        "SUM(CASE WHEN cache_reported = 1 THEN "
        "COALESCE(total_tokens, input_tokens + output_tokens) - output_tokens "
        "ELSE 0 END) AS cache_basis_tokens",
        "SUM(CASE WHEN cache_reported = 1 THEN cache_read_input_tokens "
        "ELSE 0 END) AS cache_read_reported_tokens",
        "group_concat(CASE WHEN currency <> '' THEN amount END, ',') AS amounts",
    ]
    params: list[Any] = [USAGE_OUTCOME_ERROR, PRICING_STATUS_UNPRICED, USAGE_OUTCOME_SUCCESS]
    group = ", ".join([*aliases, "currency"])
    sql = f"SELECT {', '.join(select)} FROM usage_record WHERE {where} GROUP BY {group}"
    return sql, params


def _bucket_day(bucket: str, zone: ZoneInfo, cache: dict[str, str]) -> str:
    """``2026-12-08T03:2`` (UTC, third quarter of 03h) -> local ``YYYY-MM-DD``."""
    day = cache.get(bucket)
    if day is None:
        hour_text, quarter = bucket.rsplit(":", 1)
        start = datetime.strptime(hour_text, "%Y-%m-%dT%H").replace(tzinfo=timezone.utc)
        moment = start + timedelta(minutes=15 * int(quarter))
        day = moment.astimezone(zone).date().isoformat()
        cache[bucket] = day
    return day


def _aggregate(
    rows: Iterable[sqlite3.Row], group_by: list[str], zone: ZoneInfo
) -> list[dict[str, Any]]:
    groups: dict[tuple[str | None, ...], dict[str, Any]] = {}
    amounts: dict[tuple[str | None, ...], dict[str, Decimal]] = {}
    days: dict[str, str] = {}
    for row in rows:
        parts: list[str | None] = []
        for index, name in enumerate(group_by):
            value = row[f"g{index}"]
            if name == "day":
                parts.append(_bucket_day(str(value), zone, days))
            else:
                parts.append(None if value is None else str(value))
        key = tuple(parts)
        group = groups.get(key)
        if group is None:
            group = {
                "key": dict(zip(group_by, key, strict=True)),
                "calls": 0,
                "errors": 0,
                "unpriced_calls": 0,
                **{column: 0 for column in _TOKEN_COLUMNS},
                "total_tokens": 0,
                "cache_reported_calls": 0,
                "cache_basis_tokens": 0,
                "cache_read_reported_tokens": 0,
            }
            groups[key] = group
            amounts[key] = {}
        group["calls"] += int(row["calls"])
        group["errors"] += int(row["errors"] or 0)
        # Me P-030: a failed call has no price to miss; only successes count (in SQL).
        group["unpriced_calls"] += int(row["unpriced_calls"] or 0)
        for column in (
            *_TOKEN_COLUMNS,
            "total_tokens",
            "cache_reported_calls",
            "cache_basis_tokens",
            "cache_read_reported_tokens",
        ):
            group[column] += int(row[column] or 0)
        if row["amounts"] and row["currency"]:
            bucket = amounts[key]
            total = bucket.get(row["currency"], Decimal("0"))
            for text in str(row["amounts"]).split(","):
                try:
                    total += Decimal(text)
                except InvalidOperation:
                    continue
            bucket[row["currency"]] = total
    result: list[dict[str, Any]] = []
    for key in sorted(
        groups, key=lambda item: tuple("" if part is None else part for part in item)
    ):
        group = groups[key]
        group["amounts"] = [
            {"currency": currency, "amount": str(total)}
            for currency, total in sorted(amounts[key].items())
        ]
        result.append(group)
    return result


class LiteUsageRecordRepository:
    """:class:`UsageBillingRecordRepository` for the text services, writing ``usage_record``."""

    def __init__(self, store: UsageStore, config_store: ConfigStore) -> None:
        self._store = store
        self._config_store = config_store

    async def create_record(
        self,
        trace_id: str,
        request_id: str,
        provider: str,
        model_id: str,
        model_uuid: str | None,
        raw_usage: Mapping[str, Any],
        provider_model: str | None = None,
        *,
        pricing_uuid: str | None = None,
        currency: str | None = None,
        amount: Decimal | None = None,
        user_usage: Mapping[str, Any] | None = None,
        user_amount: Decimal | None = None,
        user_currency: str | None = None,
        extra_config: Mapping[str, Any] | None = None,
        allow_missing_model_uuid: bool = False,
    ) -> None:
        snapshot = self._config_store.snapshot()
        config = snapshot.config
        if not config.server.usage_log:
            return
        context = current_usage_context()
        attempts = current_attempt_counter()
        tokens = llm_raw_usage_token_columns(dict(raw_usage))
        failed = (
            extra_config is not None
            and extra_config.get(USAGE_EXTRA_KEY_OUTCOME) == USAGE_OUTCOME_FAILED
        )
        model = config.model(model_id)
        charge = charge_for_record(
            model.pricing if model is not None else None,
            raw_usage,
            extra_config=extra_config,
            at=context.started_wall if context is not None else datetime.now(timezone.utc),
        )
        row = UsageRow(
            modality=context.modality if context else "llm",
            endpoint=context.endpoint if context else "unknown",
            model_id=model_id,
            provider_id=model.provider if model is not None else None,
            outcome=USAGE_OUTCOME_ERROR if failed else USAGE_OUTCOME_SUCCESS,
            request_id=request_id,
            trace_id=trace_id,
            conversation_id=context.conversation_id if context else None,
            purpose=context.purpose if context else None,
            duration_ms=context.elapsed_ms() if context else None,
            total_tokens=BillableTokens.from_usage(raw_usage).total,
            error_code=_failed_error_code(extra_config) if failed else None,
            cache_reported=_cache_reported(raw_usage, tokens),
            config_revision=snapshot.active_revision,
            upstream_attempts=attempts.count if attempts is not None else None,
            **tokens,
        )
        if charge is not None:
            row.pricing_status = PRICING_STATUS_PRICED
            row.pricing_source = PRICING_SOURCE_CONFIG
            row.currency = charge.currency
            row.amount = decimal_text(charge.amount)
            row.price_snapshot = json.dumps(charge.snapshot, ensure_ascii=False, sort_keys=True)
        try:
            await self._store.insert(row)
        except sqlite3.Error:
            logger.exception("usage_record insert failed request_id=%s", request_id)
            return
        if context is not None:
            context.recorded = True


def _cache_reported(raw_usage: Mapping[str, Any], tokens: Mapping[str, int]) -> int | None:
    """The flag set by the text path, else 1 when a cache count is positive.

    Paths that cannot tell (no flag, no cache tokens) leave NULL rather than
    claim the upstream said nothing.
    """
    positive = (
        int(tokens.get("cache_read_input_tokens") or 0) > 0
        or int(tokens.get("cache_creation_input_tokens") or 0) > 0
    )
    flag = raw_usage.get(USAGE_KEY_CACHE_REPORTED)
    if flag is None:
        return 1 if positive else None
    return 1 if positive or bool(flag) else 0


def _failed_error_code(extra_config: Mapping[str, Any] | None) -> str | None:
    value = (extra_config or {}).get(USAGE_EXTRA_KEY_ERROR_CODE)
    return str(value) if value else None


__all__ = [
    "GROUP_BY_FIELDS",
    "USAGE_SNAPSHOT_FIELDS",
    "LiteUsageRecordRepository",
    "UsageFilter",
    "UsageQueryError",
    "UsageRow",
    "UsageStore",
    "parse_group_by",
    "parse_time_bound",
    "utc_timestamp",
]
