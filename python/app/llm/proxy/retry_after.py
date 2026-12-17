"""限流等待提示（Retry-After）的解析：响应头优先，其次错误信封 / SSE error 帧字段。

只产出"建议等待秒数"，不做任何等待决策——等不等、等多久上限由 agent 层的
限流交接（``app.agent.rate_limit_handoff``）裁决。解析失败、负数一律视为没有提示。
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any

import httpx

from .constants import (
    MILLISECONDS_PER_SECOND,
    RETRY_AFTER_HEADER,
    RETRY_AFTER_MS_FIELDS,
    RETRY_AFTER_SECONDS_FIELDS,
)


def _non_negative(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        return None
    try:
        number = float(value)
    except ValueError:
        return None
    return number if number >= 0 else None


def parse_retry_after_header(value: str | None, *, now: datetime | None = None) -> float | None:
    """``Retry-After`` 头：秒数或 HTTP-date；过去的时间点记 0。"""
    text = (value or "").strip()
    if not text:
        return None
    seconds = _non_negative(text)
    if seconds is not None:
        return seconds
    try:
        moment = parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return max(0.0, (moment - (now or datetime.now(UTC))).total_seconds())


def retry_after_from_fields(*mappings: Mapping[str, Any]) -> float | None:
    """按顺序在若干错误字典里找等待提示；秒字段优先于毫秒字段。"""
    for mapping in mappings:
        for key in RETRY_AFTER_SECONDS_FIELDS:
            seconds = _non_negative(mapping.get(key))
            if seconds is not None:
                return seconds
        for key in RETRY_AFTER_MS_FIELDS:
            millis = _non_negative(mapping.get(key))
            if millis is not None:
                return millis / MILLISECONDS_PER_SECOND
    return None


def retry_after_from_response(response: httpx.Response, *mappings: Mapping[str, Any]) -> float | None:
    """HTTP 错误响应的等待提示：``Retry-After`` 头优先，缺失时读信封字段。"""
    header = parse_retry_after_header(response.headers.get(RETRY_AFTER_HEADER))
    return header if header is not None else retry_after_from_fields(*mappings)
