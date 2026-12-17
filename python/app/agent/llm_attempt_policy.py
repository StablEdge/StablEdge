"""按 DAB 稳定码细分的重试预算与"作废这次尝试"事件（``ainvoke_with_retry`` 的辅助）。

- ``CodeRetryBudget``：个别码（``DAB_CODE_RETRY_CAPS``）在一次调用内按码单独计数，次数用完即视同耗尽，
  其余码沿用调用方的退避预算；
- ``emit_attempt_retract``：失败码属于 ``RETRACT_ATTEMPT_DAB_CODES`` 时派发 ``llm_attempt_retract``，
  stream_routes 据此让前端撤回失败那次尝试已外发的段（重试前、最终失败时都派发）。
"""

from __future__ import annotations

from typing import Any

from app.agent.custom_event_dispatch import emit_custom_event
from app.agent.llm_retry_codes import (
    CUSTOM_EVENT_LLM_ATTEMPT_RETRACT,
    DAB_CODE_RETRY_CAPS,
    RETRACT_ATTEMPT_DAB_CODES,
)
from app.llm.proxy.errors import BackendProxyHttpError


def dab_error_code(exc: BaseException) -> str:
    """异常链上第一处结构化信封的 code；没有结构化信封时为空串。"""
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, BackendProxyHttpError):
            return current.info.code or ""
        current = current.__cause__ or current.__context__
    return ""


class CodeRetryBudget:
    """一次 ``ainvoke_with_retry`` 调用内按码计数的重试上限。"""

    def __init__(self, max_retries: int) -> None:
        self._max_retries = max_retries
        self._failures: dict[str, int] = {}

    def exhausted(self, exc: BaseException) -> bool:
        """记一次失败；该码有单独上限且这次失败已超出上限时返回 True。"""
        code = dab_error_code(exc)
        cap = DAB_CODE_RETRY_CAPS.get(code)
        if cap is None:
            return False
        self._failures[code] = self._failures.get(code, 0) + 1
        return self._failures[code] > cap

    def max_attempts(self, exc: BaseException, attempt: int) -> int:
        """``llm_retry`` 进度条的分母：有单独上限的码按上限显示，且不小于当前序号。"""
        cap = DAB_CODE_RETRY_CAPS.get(dab_error_code(exc))
        limit = self._max_retries if cap is None else min(cap, self._max_retries)
        return max(limit, attempt)


async def emit_attempt_retract(exc: BaseException, config: Any) -> None:
    """失败码要求作废这次尝试时派发 ``llm_attempt_retract``（payload 只带 code）；其余失败不派发。"""
    code = dab_error_code(exc)
    if code in RETRACT_ATTEMPT_DAB_CODES:
        await emit_custom_event(CUSTOM_EVENT_LLM_ATTEMPT_RETRACT, {"code": code}, config, warn=True)
