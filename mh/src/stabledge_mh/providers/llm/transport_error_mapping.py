"""httpx 传输层异常 → 结构化 ``RetryableProviderException``。

背景（2026-09-10 错误复盘）：部分 adapter（codex_responses / general_completions
等）的非流式 ``generate`` 只处理了 HTTP 状态码错误，``httpx.ConnectTimeout`` /
``httpx.ConnectError`` 这类在拿到响应之前就失败的传输异常会原样穿透到
``unhandled_exception_handler``，对外表现为 500 ``INTERNAL_ERROR``，且 key
failover 不会触发。

本模块提供一个与 provider 无关的映射入口，供 application 层（多 key 重试循环）
和各 adapter 共用，保证：

  * 连接超时 → ``PROVIDER_CONNECT_TIMEOUT``（HTTP 504）
  * 读 / 写 / 连接池超时 → ``PROVIDER_READ_TIMEOUT``（HTTP 504）
  * DNS / 拒绝连接 / 连接被重置 → ``PROVIDER_CONNECTION_FAILED``（HTTP 502）
  * 上游中途断开（``RemoteProtocolError``）→ ``PROVIDER_UPSTREAM_DISCONNECTED``（HTTP 502）
  * 其他 httpx 错误 → ``PROVIDER_CALL_FAILED``（HTTP 502）

所有分类均 retryable：传输层失败与请求体无关，切换凭据 / 重试是安全的。
``upstream_error`` 里保留异常类型与文本，便于日志 / 幂等记录归因到具体供应商。
"""

from __future__ import annotations

from typing import Any

import httpx

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.infra.logging.logger import get_logger

logger = get_logger("model_hub.provider_transport")

# 与 ``STREAM_ERROR_TYPE_*`` 常量对齐的 transport 分类标签，写入 ``upstream_error``
# 供下游（日志、幂等记录、SSE error 帧）直接使用。
TRANSPORT_KIND_CONNECT_TIMEOUT = "connect_timeout"
TRANSPORT_KIND_READ_TIMEOUT = "read_timeout"
TRANSPORT_KIND_CONNECTION_FAILED = "connection_failed"
TRANSPORT_KIND_UPSTREAM_DISCONNECT = "upstream_disconnect"
TRANSPORT_KIND_OTHER = "transport_error"

_MAX_DETAIL_CHARS = 500


def classify_transport_error(exc: BaseException) -> tuple[ErrorCodeEnum, str] | None:
    """返回 ``(ErrorCodeEnum, transport_kind)``；非 httpx 传输异常返回 ``None``。

    :param exc: 任意异常。
    :return: 分类结果或 ``None``。
    """
    if isinstance(exc, httpx.ConnectTimeout):
        return ErrorCodeEnum.PROVIDER_CONNECT_TIMEOUT, TRANSPORT_KIND_CONNECT_TIMEOUT
    if isinstance(exc, (httpx.ReadTimeout, httpx.WriteTimeout, httpx.PoolTimeout)):
        return ErrorCodeEnum.PROVIDER_READ_TIMEOUT, TRANSPORT_KIND_READ_TIMEOUT
    if isinstance(exc, httpx.TimeoutException):
        return ErrorCodeEnum.PROVIDER_READ_TIMEOUT, TRANSPORT_KIND_READ_TIMEOUT
    if isinstance(exc, httpx.RemoteProtocolError):
        return ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED, TRANSPORT_KIND_UPSTREAM_DISCONNECT
    if isinstance(exc, httpx.ConnectError):
        return ErrorCodeEnum.PROVIDER_CONNECTION_FAILED, TRANSPORT_KIND_CONNECTION_FAILED
    if isinstance(exc, httpx.TransportError):
        return ErrorCodeEnum.PROVIDER_CONNECTION_FAILED, TRANSPORT_KIND_CONNECTION_FAILED
    if isinstance(exc, httpx.HTTPError):
        return ErrorCodeEnum.PROVIDER_CALL_FAILED, TRANSPORT_KIND_OTHER
    return None


def is_transport_error(exc: BaseException) -> bool:
    """``exc`` 是否为 httpx 传输层异常（不含已收到状态码的 ``HTTPStatusError``）。"""
    return isinstance(exc, httpx.HTTPError) and not isinstance(exc, httpx.HTTPStatusError)


def exception_detail(exc: BaseException) -> str:
    """异常文本；``httpx`` 的超时异常 ``str()`` 常为空，此时回退到类名。"""
    detail = str(exc).strip()
    if detail:
        return detail[:_MAX_DETAIL_CHARS]
    return type(exc).__name__


def transport_upstream_error(
    exc: BaseException,
    *,
    provider: str | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """构造 ``upstream_error`` 诊断字典（无供应商 body，因为请求未得到响应）。

    ``upstream_error`` 会原样进入对外错误响应，所以这里刻意不放上游 URL / key；
    这些字段由 application 层的 ``provider call retryable ... upstream_url=`` 日志承载。
    """
    classified = classify_transport_error(exc)
    payload: dict[str, Any] = {
        "kind": classified[1] if classified else TRANSPORT_KIND_OTHER,
        "exception_type": f"{type(exc).__module__}.{type(exc).__name__}",
        "detail": exception_detail(exc),
    }
    if provider:
        payload["provider"] = provider
    if extra:
        payload.update(extra)
    return payload


def map_transport_error(
    exc: BaseException,
    *,
    operation: str,
    provider: str | None = None,
    url: str | None = None,
) -> RetryableProviderException:
    """把 httpx 传输异常包装成 ``RetryableProviderException``。

    :param exc: 原始 httpx 异常（也接受非 httpx 异常，统一归为 ``PROVIDER_CALL_FAILED``）。
    :param operation: 出错的操作描述，例如 ``"openai responses call"``。
    :param provider: 供应商标识（写入 ``upstream_error.provider``）。
    :param url: 上游 URL，仅用于服务端日志行，不进入对外 ``upstream_error``。
    :return: 带精确错误码与 ``upstream_error`` 的可重试异常。
    """
    classified = classify_transport_error(exc)
    code = classified[0] if classified else ErrorCodeEnum.PROVIDER_CALL_FAILED
    kind = classified[1] if classified else TRANSPORT_KIND_OTHER
    message = f"{operation} failed: {kind} ({exception_detail(exc)})"
    logger.warning(
        "upstream transport error operation=%s provider=%s code=%s exception=%s url=%s",
        operation,
        provider,
        code.value,
        f"{type(exc).__module__}.{type(exc).__name__}",
        url,
    )
    mapped = RetryableProviderException(
        message=message,
        code=code,
        upstream_error=transport_upstream_error(exc, provider=provider),
    )
    mapped.__cause__ = exc
    return mapped
