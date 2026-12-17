"""推理请求遇到「他处改密」401 时的收口（内测问题 0077）。

DAB 透传 UB 的 401 + ``PASSWORD_CHANGED`` 时，``http_error_from_response``（stream.py 的 HTTP 错误入口）
把 ``code`` 记为 ``PASSWORD_CHANGED``。推理调用由 ``guard_*`` 包上 ``password_changed_guard``：沿异常链
识别它，标记凭据提供器拒收该登录上下文的后续租约，再改抛与宿主同形的
``CREDENTIAL_SESSION_INVALID``（message 带 ``error=PASSWORD_CHANGED``），前端据此走单飞登出。
裸 401、其它 code 一律不碰，保持原逻辑。

Q-91 强制改密：DAB 在 SSE 建立前返回 403 + 4223（``detail.code``，``dab_code`` 可能是
``ENTITLEMENT_UNAVAILABLE``）。同一入口把 ``code`` 改记为 ``CREDENTIAL_PASSWORD_CHANGE_REQUIRED``、
不可重试；会话仍有效，不标记提供器、不归为额度不可用或登录过期。
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import contextmanager
from dataclasses import replace
from typing import ParamSpec, TypeVar

import httpx

from app.credentials import credential_provider
from app.credentials.password_change_required import (
    CODE_PASSWORD_CHANGE_REQUIRED,
    is_password_change_required_http_response,
)
from app.credentials.password_changed import (
    ERROR_PASSWORD_CHANGED,
    HTTP_UNAUTHORIZED,
    is_password_changed_http_response,
    password_changed_error,
)

from .errors import BackendProxyHttpError, error_from_response

_P = ParamSpec("_P")
_T = TypeVar("_T")


def http_error_from_response(response: httpx.Response) -> BackendProxyHttpError:
    """``errors.error_from_response`` 之上的改判：401 + ``PASSWORD_CHANGED`` 时 ``code`` 记为 ``PASSWORD_CHANGED``。

    只换 ``code``：401 的 category 与 code 无关，detail 及其它字段不变；其余响应原样返回。
    403 + 4223（Q-91）时 ``code`` 记为 ``CREDENTIAL_PASSWORD_CHANGE_REQUIRED`` 且不可重试。
    """
    error = error_from_response(response)
    if is_password_change_required_http_response(response):
        return BackendProxyHttpError(replace(error.info, code=CODE_PASSWORD_CHANGE_REQUIRED, retryable=False))
    if not is_password_changed_http_response(response):
        return error
    return BackendProxyHttpError(replace(error.info, code=ERROR_PASSWORD_CHANGED))


def is_password_changed(exc: BaseException | None) -> bool:
    """异常链里是否有 DAB 的 401 + ``PASSWORD_CHANGED``。"""
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, BackendProxyHttpError):
            return current.status == HTTP_UNAUTHORIZED and current.info.code == ERROR_PASSWORD_CHANGED
        current = current.__cause__ or current.__context__
    return False


@contextmanager
def password_changed_guard(auth_context_id: str) -> Iterator[None]:
    """包住一次 DAB 推理请求：命中改密 401 时标记提供器并改抛会话失效错误。"""
    try:
        yield
    except Exception as exc:
        if not is_password_changed(exc):
            raise
        credential_provider().mark_password_changed(auth_context_id)
        raise password_changed_error() from exc


def guard_call(auth_context_id: str, fn: Callable[_P, _T]) -> Callable[_P, _T]:
    """同步推理调用包上 ``password_changed_guard``。"""

    def guarded(*args: _P.args, **kwargs: _P.kwargs) -> _T:
        with password_changed_guard(auth_context_id):
            return fn(*args, **kwargs)

    return guarded


def guard_acall(auth_context_id: str, fn: Callable[_P, Awaitable[_T]]) -> Callable[_P, Awaitable[_T]]:
    """异步推理调用包上 ``password_changed_guard``。"""

    async def guarded(*args: _P.args, **kwargs: _P.kwargs) -> _T:
        with password_changed_guard(auth_context_id):
            return await fn(*args, **kwargs)

    return guarded


def guard_iter(auth_context_id: str, fn: Callable[_P, Iterator[_T]]) -> Callable[_P, Iterator[_T]]:
    """同步流式推理包上 ``password_changed_guard``：迭代全程都在守卫内。"""

    def guarded(*args: _P.args, **kwargs: _P.kwargs) -> Iterator[_T]:
        with password_changed_guard(auth_context_id):
            yield from fn(*args, **kwargs)

    return guarded


def guard_aiter(auth_context_id: str, fn: Callable[_P, AsyncIterator[_T]]) -> Callable[_P, AsyncIterator[_T]]:
    """异步流式推理包上 ``password_changed_guard``：迭代全程都在守卫内。"""

    async def guarded(*args: _P.args, **kwargs: _P.kwargs) -> AsyncIterator[_T]:
        with password_changed_guard(auth_context_id):
            async for item in fn(*args, **kwargs):
                yield item

    return guarded


__all__ = [
    "guard_acall",
    "guard_aiter",
    "guard_call",
    "guard_iter",
    "http_error_from_response",
    "is_password_changed",
    "password_changed_guard",
]
