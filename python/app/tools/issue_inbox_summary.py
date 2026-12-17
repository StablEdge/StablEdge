"""宿主待办计数（0.4.7 P7）：``/secure/issue/inbox/summary``，只给 head 的 ``inbox`` 键用。

只回两个数（待接受、逾期），不带条目内容；外部任务的会话由宿主拒绝（``ISSUE_AGENT_INBOX_DENIED``）。
宿主拒绝、不可用或回包不对时抛 :class:`InboxSummaryUnavailable`，调用方本轮不出值。
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.config import config
from app.security_proxy.compat import loopback_client
from app.tools.issue_inbox_constants import (
    INBOX_SUMMARY_TIMEOUT_SECONDS,
    ISSUE_INBOX_SUMMARY_ROUTE,
    SUMMARY_FIELD_OVERDUE,
    SUMMARY_FIELD_PENDING_ACCEPT,
)


class InboxSummaryUnavailable(RuntimeError):
    """宿主拒绝（含外部任务会话）、不可用或回包不对。"""


@dataclass(frozen=True, slots=True)
class InboxCounts:
    pending_accept: int
    overdue: int


def _count(data: Mapping[str, Any], field: str) -> int:
    value = data.get(field)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise InboxSummaryUnavailable(f"bad {field}")
    return value


def parse_counts(data: Any) -> InboxCounts:
    if not isinstance(data, Mapping):
        raise InboxSummaryUnavailable("bad body")
    return InboxCounts(
        pending_accept=_count(data, SUMMARY_FIELD_PENDING_ACCEPT),
        overdue=_count(data, SUMMARY_FIELD_OVERDUE),
    )


async def fetch_counts(thread_id: str) -> InboxCounts:
    """POST 到宿主取两个计数；任何失败都抛 :class:`InboxSummaryUnavailable`。"""
    if not thread_id:
        raise InboxSummaryUnavailable("no thread")
    try:
        async with loopback_client() as client:
            resp = await client.post(
                f"{config.rust_security_url.rstrip('/')}{ISSUE_INBOX_SUMMARY_ROUTE}",
                json={"thread_id": thread_id},
                timeout=INBOX_SUMMARY_TIMEOUT_SECONDS,
            )
        if resp.is_error:
            raise InboxSummaryUnavailable(f"HTTP {resp.status_code}")
        return parse_counts(resp.json())
    except InboxSummaryUnavailable:
        raise
    except Exception as error:  # noqa: BLE001 - 计数只是提示，任何意外都按取不到处理
        raise InboxSummaryUnavailable(type(error).__name__) from error
