"""把 ``stabledge_mh.MeCore`` 包成推理路径用的 :class:`~.client.MeCoreClient`。

组件有自己的 ``CoreError`` / ``CallContext``（字段与 ``client`` 里的同名类一致，但不是同一个类）。推理路径
（``runs`` / ``routing``）和管道方法表只认 ``client.CoreError``，所以组件抛的错误在这里一一换过去，否则组件的
业务失败（上游 401、额度用尽……）会被当成未知异常；``CallContext`` 也在这里换成组件的类型。
组件之外的异常不改，照原样往上抛。

Q-554b：组件的 ``CallContext`` 有 ``expected_config_revision``、``CoreError`` 有 ``precondition_failed`` 才算支持配置
版本检查（:attr:`MhClient.supports_revision_check`）；旧包带了期望版本就拒发，不偷偷丢掉这个条件。
上游请求数上限 ``max_upstream_attempts`` 同理（:attr:`MhClient.supports_attempt_cap`）。
"""

from __future__ import annotations

import inspect
from collections.abc import AsyncIterator, Callable, Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from .client import CODE_ATTEMPT_CAP_UNSUPPORTED, CODE_REVISION_CHECK_UNSUPPORTED, CallContext, CoreError

_DEFAULT_STATUS = 500
_HTTP_BAD_REQUEST = 400
_FIELD_EXPECTED_REVISION = "expected_config_revision"
_FIELD_PRECONDITION_FAILED = "precondition_failed"
_FIELD_MAX_UPSTREAM_ATTEMPTS = "max_upstream_attempts"


def _accepts(factory: Callable[..., Any], name: str) -> bool:
    try:
        return name in inspect.signature(factory).parameters
    except (TypeError, ValueError):
        return False


def revision_check_unsupported() -> CoreError:
    return CoreError(
        CODE_REVISION_CHECK_UNSUPPORTED,
        "the installed model core cannot check the config revision",
        status=_HTTP_BAD_REQUEST,
        retryable=False,
    )


def attempt_cap_unsupported() -> CoreError:
    return CoreError(
        CODE_ATTEMPT_CAP_UNSUPPORTED,
        "the installed model core cannot cap upstream attempts",
        status=_HTTP_BAD_REQUEST,
        retryable=False,
    )


def to_core_error(exc: BaseException) -> CoreError:
    """组件的 ``CoreError`` → sidecar 的 ``CoreError``；字段类型不对的按缺省处理。"""
    status = getattr(exc, "status", _DEFAULT_STATUS)
    retryable = getattr(exc, "retryable", None)
    detail = getattr(exc, "detail", None)
    return CoreError(
        str(getattr(exc, "code", "") or ""),
        str(getattr(exc, "message", "") or ""),
        status=status if isinstance(status, int) and not isinstance(status, bool) else _DEFAULT_STATUS,
        retryable=retryable if isinstance(retryable, bool) else None,
        detail=detail if isinstance(detail, dict) else None,
        precondition_failed=getattr(exc, _FIELD_PRECONDITION_FAILED, False) is True,
    )


@contextmanager
def mapped_errors(error_type: type[BaseException]) -> Iterator[None]:
    """块里抛出的 ``error_type``（组件的 ``CoreError``）换成 sidecar 的 ``CoreError`` 再抛。"""
    try:
        yield
    except error_type as exc:
        raise to_core_error(exc) from exc


class MhClient:
    """一个已经 ``start`` 成功的组件实例；只开放推理路径用到的入口。"""

    def __init__(self, core: Any, package: Any) -> None:
        self._core = core
        self._error_type: type[BaseException] = package.CoreError
        self._context_type: Callable[..., Any] = package.CallContext
        #: 组件能在发请求前比较配置版本，并用类型化标记说明「没发」。
        self.supports_revision_check = _accepts(self._context_type, _FIELD_EXPECTED_REVISION) and _accepts(
            self._error_type, _FIELD_PRECONDITION_FAILED
        )
        #: 组件接受调用方给的上游请求数上限。
        self.supports_attempt_cap = _accepts(self._context_type, _FIELD_MAX_UPSTREAM_ATTEMPTS)

    def _context(self, ctx: CallContext) -> Any:
        fields: dict[str, Any] = {
            "trace_id": ctx.trace_id,
            "request_id": ctx.request_id,
            "caller": ctx.caller,
            "purpose": ctx.purpose,
            "deadline_ms": ctx.deadline_ms,
            "idempotency_key": ctx.idempotency_key,
        }
        if ctx.expected_config_revision:
            if not self.supports_revision_check:
                raise revision_check_unsupported()
            fields[_FIELD_EXPECTED_REVISION] = ctx.expected_config_revision
        if ctx.max_upstream_attempts is not None:
            if not self.supports_attempt_cap:
                raise attempt_cap_unsupported()
            fields[_FIELD_MAX_UPSTREAM_ATTEMPTS] = ctx.max_upstream_attempts
        return self._context_type(**fields)

    def public_models(self) -> list[dict[str, Any]]:
        with mapped_errors(self._error_type):
            return self._core.public_models()

    async def messages(self, body: Mapping[str, Any], *, ctx: CallContext) -> dict[str, Any]:
        with mapped_errors(self._error_type):
            return await self._core.messages(body, ctx=self._context(ctx))

    async def messages_stream(self, body: Mapping[str, Any], *, ctx: CallContext) -> AsyncIterator[Any]:
        stream = self._core.messages_stream(body, ctx=self._context(ctx))
        try:
            with mapped_errors(self._error_type):
                async for event in stream:
                    yield event
        finally:
            aclose = getattr(stream, "aclose", None)
            if aclose is not None:
                await aclose()

    async def image_submit(self, body: Mapping[str, Any], *, ctx: CallContext) -> dict[str, Any]:
        with mapped_errors(self._error_type):
            return await self._core.image_submit(body, ctx=self._context(ctx))

    async def image_task(self, task_id: str) -> dict[str, Any]:
        with mapped_errors(self._error_type):
            return await self._core.image_task(task_id)

    async def image_cancel(self, task_id: str) -> dict[str, Any]:
        with mapped_errors(self._error_type):
            return await self._core.image_cancel(task_id)

    def media_file(self, file_id: str) -> Path:
        with mapped_errors(self._error_type):
            return Path(self._core.media_file(file_id))

    async def config_request(
        self,
        method: str,
        path: str,
        *,
        body: Any = None,
        query: Mapping[str, str] | None = None,
        locale: str | None = None,
    ) -> Any:
        """配置页同一条路（生图也用它查模型能力）；回 ``ConfigResponse(status, body)``，4xx/5xx 不抓。"""
        with mapped_errors(self._error_type):
            return await self._core.config_request(method, path, body=body, query=query, locale=locale)
