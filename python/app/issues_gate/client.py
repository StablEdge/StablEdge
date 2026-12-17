"""向宿主 ``/secure/issue/exec-gate`` 询问：本会话能否做某类间接执行。

是否受任务约束只由宿主 issues gate 判定，这里不做任何推断；问不到（网络错误、
超时、非 2xx、回包不认识）一律按拒绝处理（fail-closed）。连不上、判定超时、任务库忙
三种情况文案分开，后两种重试 1 次（:mod:`app.issues_gate.transport`）。
"""

from __future__ import annotations

import logging
from typing import Any

from app.config import config
from app.issues_gate import transport
from app.issues_gate.constants import (
    DENIED_HINT,
    EXEC_GATE_ROUTE,
    EXEC_GATE_TIMEOUT_SECONDS,
    FIELD_ALLOWED,
    FIELD_CODE,
    FIELD_MESSAGE,
    ISSUE_INDIRECT_EXEC_DENIED,
    STORE_BUSY_DETAIL,
    TIMEOUT_DETAIL,
    UNREACHABLE_DETAIL,
)
from app.issues_gate.transport_constants import FAILURE_TIMEOUT, ISSUE_GATE_STORE_BUSY
from app.security_proxy.compat import loopback_client

logger = logging.getLogger(__name__)


def unreachable_message(action: str) -> str:
    return f"{ISSUE_INDIRECT_EXEC_DENIED}: {UNREACHABLE_DETAIL}（{action}）"


def failure_message(action: str, failure: str | None) -> str:
    """问不到时的拒绝文案：判定超时与连不上分开。"""
    if failure == FAILURE_TIMEOUT:
        return f"{ISSUE_INDIRECT_EXEC_DENIED}: {TIMEOUT_DETAIL}（{action}）"
    return unreachable_message(action)


def busy_message(action: str) -> str:
    """任务库忙：宿主间接执行守门拿忙码当拒绝码，这里沿用。"""
    return f"{ISSUE_GATE_STORE_BUSY}: {STORE_BUSY_DETAIL}（{action}）"


async def _post(thread_id: str, action: str) -> Any:
    async with loopback_client() as client:
        resp = await client.post(
            f"{config.rust_security_url.rstrip('/')}{EXEC_GATE_ROUTE}",
            json={"thread_id": thread_id, "action": action},
            timeout=EXEC_GATE_TIMEOUT_SECONDS,
        )
    if resp.is_error:
        raise RuntimeError(f"HTTP {resp.status_code}")
    return resp.json()


def _verdict(data: Any, action: str) -> str | None:
    if not isinstance(data, dict) or not isinstance(data.get(FIELD_ALLOWED), bool):
        logger.warning(
            "issues exec-gate unrecognized reply code=%s action=%s reply_type=%s",
            ISSUE_INDIRECT_EXEC_DENIED,
            action,
            type(data).__name__,
        )
        return unreachable_message(action)
    if data[FIELD_ALLOWED]:
        return None
    message = str(data.get(FIELD_MESSAGE) or "").strip()
    if message:
        return message
    code = str(data.get(FIELD_CODE) or ISSUE_INDIRECT_EXEC_DENIED)
    return f"{code}: {DENIED_HINT}（{action}）"


async def check(thread_id: str | None, action: str) -> str | None:
    """返回 ``None`` 表示放行，否则返回给模型看的拒绝文本。

    ``thread_id`` 为空表示不在任何会话里（例如宿主内部调用），按不受约束放行。
    """
    if thread_id is None or not thread_id.strip():
        return None
    asked = await transport.ask(lambda: _post(thread_id, action), action)
    if asked.failure is not None:
        # 只记异常类型：异常文本可能带请求体里的完整 thread_id。
        logger.warning(
            "issues exec-gate unreachable code=%s action=%s failure=%s error=%s",
            ISSUE_INDIRECT_EXEC_DENIED,
            action,
            asked.failure,
            asked.error,
        )
        return failure_message(action, asked.failure)
    if transport.is_busy_reply(asked.reply):
        return busy_message(action)
    return _verdict(asked.reply, action)
