"""operator 取宿主实例租约的重试（#26 ④）。

宿主短暂不可用（5xx）或上一轮刚结束、租约还没释放（409「already running」）时退避重试；
其它 4xx 是请求本身的问题，重试也不会好，原样抛出。首次调用之外最多重试 ``SUBAGENT_LEASE_RETRIES`` 次，
用尽抛最后一次的错误，调用方报的错误与以前一样。重试沿用同一个 run_id：宿主把同一 run_id 的再次 acquire
当作成功（上一次其实已提交、只是响应丢了），不会撞上自己留下的租约。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from http import HTTPStatus
from typing import Any

import httpx

from app.tools.delegate_constants import (
    SUBAGENT_LEASE_BUSY_TEXT,
    SUBAGENT_LEASE_RETRIES,
    SUBAGENT_LEASE_RETRY_BACKOFF_SECONDS,
)

logger = logging.getLogger(__name__)


def retryable(error: BaseException) -> bool:
    if not isinstance(error, httpx.HTTPStatusError):
        return False
    status = error.response.status_code
    if status >= HTTPStatus.INTERNAL_SERVER_ERROR:
        return True
    return status == HTTPStatus.CONFLICT and SUBAGENT_LEASE_BUSY_TEXT in str(error)


async def acquire_with_retry(call: Callable[[], Awaitable[dict[str, Any]]]) -> dict[str, Any]:
    retry = 0
    while True:
        try:
            return await call()
        except Exception as error:
            if retry >= SUBAGENT_LEASE_RETRIES or not retryable(error):
                raise
            retry += 1
            logger.info("Operator lease acquire retry %s/%s: %s", retry, SUBAGENT_LEASE_RETRIES, type(error).__name__)
        await asyncio.sleep(SUBAGENT_LEASE_RETRY_BACKOFF_SECONDS * (2 ** (retry - 1)))
