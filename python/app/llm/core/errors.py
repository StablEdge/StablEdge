"""本地核心错误的补充分类：`retryable` 兜底推断、核心内部已重试标记。

- `retryable`：核心第 1 批起错误体带 `retryable`（v0.2 §2.2），有就用；没有（老核心）时按码表推断，
  推断在核心第 1 批交付后保留一个版本再删。`ORIGIN_NOT_TRUSTED` 一律不可重试（要用户去信任地址）。
- `internal_retried`：核心已在内部重试过这次失败，sidecar 少重试一次（`app.agent.llm_retry`）。
  这个标记只在 Me 有，不进 `UpstreamErrorInfo`（DAB 契约），挂在异常对象上。
"""

from __future__ import annotations

from dataclasses import replace
from typing import Any

from app.agent.llm_retry_codes import AUTO_RETRYABLE_DAB_CODES
from app.llm.proxy.errors import BackendProxyHttpError
from app.llm.proxy.gateway_codes import GATEWAY_NON_RETRYABLE_CODES

from . import constants as c

_INTERNAL_RETRIED_ATTR = "core_internal_retried"


def infer_retryable(status: int, code: str | None) -> bool | None:
    """核心没给 `retryable` 时的推断（v0.1 D3）；判断不了返回 None（保持 fail-closed）。"""
    normalized = (code or "").strip()
    if normalized == c.CODE_ORIGIN_NOT_TRUSTED or normalized in GATEWAY_NON_RETRYABLE_CODES:
        return False
    if normalized in AUTO_RETRYABLE_DAB_CODES:
        return True
    return True if status in c.RETRYABLE_HTTP_STATUSES else None


def with_inferred_retryable(error: BackendProxyHttpError) -> BackendProxyHttpError:
    """HTTP 错误体缺 `retryable` 时补上推断值；已有的不动。"""
    info = error.info
    if isinstance(info.retryable, bool):
        return error
    inferred = infer_retryable(info.status, info.code)
    if inferred is None:
        return error
    return BackendProxyHttpError(replace(info, retryable=inferred))


def flatten_error_frame(frame: dict[str, Any]) -> dict[str, Any]:
    """核心流内 `{type:"error", error:{type, code?, message, status_code?, retryable?, ...}}` → 内部 error 事件。

    sidecar `error_from_event` 读顶层字段；没有 `code` 时用 `error.type`（overloaded_error / timeout_error
    都在重试白名单里）。
    """
    nested = frame.get("error") if isinstance(frame.get("error"), dict) else {}
    event: dict[str, Any] = {"type": c.INTERNAL_ERROR}
    code = nested.get("code") or nested.get("type")
    if code:
        event["code"] = str(code)
    status = nested.get("status_code")
    if isinstance(status, int) and not isinstance(status, bool):
        event["status"] = status
    for field in c.ERROR_FRAME_FIELDS:
        if nested.get(field) is not None:
            event[field] = nested[field]
    if not isinstance(event.get("retryable"), bool):
        inferred = infer_retryable(int(event.get("status") or 0), event.get("code"))
        if inferred is not None:
            event["retryable"] = inferred
    return event


def mark_internal_retried(exc: BaseException, event: dict[str, Any]) -> None:
    if event.get(c.FIELD_INTERNAL_RETRIED) is True:
        setattr(exc, _INTERNAL_RETRIED_ATTR, True)


def was_internal_retried(exc: BaseException | None) -> bool:
    """异常链上有核心标过「已在内部重试」的失败。"""
    current, seen = exc, set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if getattr(current, _INTERNAL_RETRIED_ATTR, False) is True:
            return True
        current = current.__cause__ or current.__context__
    return False
