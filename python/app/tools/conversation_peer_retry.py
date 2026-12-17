"""send / reply 撞上 ``database is locked`` 时的退避重试。

Host 把写库失败以业务拒绝 ``{ok:false, error:{code: PEER_STORE_FAILED, retryable:false}}`` 返回。
多数存储失败重试无用，但库被别的写短暂占着（``database is locked``）是瞬时的：send 在插入时失败、
reply 在开 Immediate 事务或插入时失败，事务随之回滚，没有写进任何东西，原样重发是安全的。
以前模型拿到这条错误只能自己再发一遍，或者干脆放弃这次通信。

只重试这一种；其他错误码、其他存储失败原样返回。create 不走这里：它在用户确认之后建对话，
重发有建出两条对话的风险。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from app.tools.conversation_constants import (
    PEER_LOCKED_RETRIES,
    PEER_LOCKED_RETRY_BACKOFF_SECONDS,
    PEER_STORE_FAILED,
    PEER_STORE_LOCKED_TEXT,
)

logger = logging.getLogger(__name__)

__all__ = ["is_store_locked", "with_locked_retry"]


def is_store_locked(result: Any) -> bool:
    """回执是不是「库被占用」的存储失败。"""
    if not isinstance(result, dict) or result.get("ok") is not False:
        return False
    error = result.get("error")
    if not isinstance(error, dict) or error.get("code") != PEER_STORE_FAILED:
        return False
    return PEER_STORE_LOCKED_TEXT in str(error.get("message") or "").lower()


async def with_locked_retry(call: Callable[[], Awaitable[dict[str, Any]]], action: str) -> dict[str, Any]:
    """调用 ``call``；回执是库锁失败时按指数退避重试 ``PEER_LOCKED_RETRIES`` 次，用尽后返回最后一次回执（与不重试时同形）。"""
    delay = PEER_LOCKED_RETRY_BACKOFF_SECONDS
    result = await call()
    for retry in range(1, PEER_LOCKED_RETRIES + 1):
        if not is_store_locked(result):
            return result
        logger.warning("peer %s hit a locked store, retry %d/%d", action, retry, PEER_LOCKED_RETRIES)
        await asyncio.sleep(delay)
        delay *= 2
        result = await call()
    return result
