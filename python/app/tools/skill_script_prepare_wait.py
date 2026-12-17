"""Windows 首次铺持久授权期间的重试：宿主返回 SKILL_SCRIPT_SANDBOX_PREPARING 时显示进度并重试同一调用。

为什么在 Sidecar 重试而不是让宿主一直挂着：首次铺授权可能要几分钟，单次请求挂那么久会被 HTTP
超时挤掉；宿主每次最多等 SKILL_SCRIPT_SANDBOX_PREPARE_WAIT_SECONDS 就返回进度，重试接上同一个后台
任务。取消复用停止链路：用户停止当前工具调用时这里的协程被取消，不再重试，宿主那边没有等待者
一段时间后自行停下（已铺的部分下次续铺）。续铺时宿主返回 SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING，
同样重试，状态条换成「上次中断了，正在接着准备」。
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

from app.agent.custom_event_dispatch import emit_custom_event
from app.agent.eventbus.names import CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING
from app.api.agent.sse import STATUS_I18N_ARG_SEPARATOR, STATUS_I18N_PREFIX
from app.skills.constants import (
    SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING_CODE,
    SKILL_SCRIPT_SANDBOX_PREPARE_RETRY_DELAY_SECONDS,
    SKILL_SCRIPT_SANDBOX_PREPARING_CODE,
    SKILL_SCRIPT_SANDBOX_PREPARING_STATUS_KEY,
    SKILL_SCRIPT_SANDBOX_RESUMING_STATUS_KEY,
)
from app.skills.generated_skill_script import SKILL_SCRIPT_SANDBOX_PREPARE_MAX_SECONDS

T = TypeVar("T")

# 会自动重试的铺授权码 → 状态条文案键。
_PREPARING_STATUS_KEYS = {
    SKILL_SCRIPT_SANDBOX_PREPARING_CODE: SKILL_SCRIPT_SANDBOX_PREPARING_STATUS_KEY,
    SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING_CODE: SKILL_SCRIPT_SANDBOX_RESUMING_STATUS_KEY,
}


def gateway_error_body(exc: BaseException) -> dict[str, Any]:
    """Security Gateway 的结构化错误体；不是 HTTP 错误或解析不了时返回空字典。"""
    response = getattr(exc, "response", None)
    if response is None:
        return {}
    try:
        body = response.json()
    except Exception:
        return {}
    return body if isinstance(body, dict) else {}


def gateway_error_progress(exc: BaseException) -> int:
    """PREPARING 错误体里的已处理对象数；缺失或非法时为 0。"""
    progress = gateway_error_body(exc).get("progress")
    if isinstance(progress, bool) or not isinstance(progress, int) or progress < 0:
        return 0
    return progress


def preparing_status_text(processed: int, key: str = SKILL_SCRIPT_SANDBOX_PREPARING_STATUS_KEY) -> str:
    return f"{STATUS_I18N_PREFIX}{key}{STATUS_I18N_ARG_SEPARATOR}{processed}"


def _preparing_status_key(exc: BaseException) -> str | None:
    """是铺授权类的可重试码就返回对应的状态条文案键，否则 None。"""
    code = gateway_error_body(exc).get("code")
    return _PREPARING_STATUS_KEYS.get(code) if isinstance(code, str) else None


async def call_until_prepared(
    call: Callable[[], Awaitable[T]],
    *,
    config: Any = None,
    max_wait: float = float(SKILL_SCRIPT_SANDBOX_PREPARE_MAX_SECONDS),
    retry_delay: float = SKILL_SCRIPT_SANDBOX_PREPARE_RETRY_DELAY_SECONDS,
    clock: Callable[[], float] = time.monotonic,
) -> T:
    """调用网关；收到 PREPARING / PREPARE_RESUMING 就发进度事件并重试，累计超过 *max_wait* 后把最后一次错误原样抛出。

    其他错误立即抛出；取消时 ``CancelledError`` 原样透传（不再重试即是取消）。
    """
    started = clock()
    while True:
        try:
            return await call()
        except Exception as exc:
            key = _preparing_status_key(exc)
            if key is None or clock() - started >= max_wait:
                raise
            processed = gateway_error_progress(exc)
        await emit_custom_event(
            CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING,
            {"text": preparing_status_text(processed, key)},
            config,
        )
        await asyncio.sleep(retry_delay)
