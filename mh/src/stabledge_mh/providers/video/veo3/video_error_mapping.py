"""Veo 3 (Vertex AI) upstream error mapping.

Google Vertex AI 返回两类错误：
  1. HTTP-level 错误（REST API 返回的非 2xx 状态码）
  2. gRPC-level 错误（LRO 响应中的 error.code / error.message）

Vertex AI canonical error codes（https://cloud.google.com/apis/design/errors）：

  HTTP  error | Canonical code          | Retryable?  | 说明
  ------------|-------------------------|-------------|----------------------
  400         | INVALID_ARGUMENT        | NonRetryable | 请求参数/输入校验失败
  400         | FAILED_PRECONDITION     | NonRetryable | 模型需白名单/组织策略禁止
  401         | UNAUTHENTICATED         | NonRetryable | OAuth token 缺失/无效/过期
  403         | PERMISSION_DENIED       | NonRetryable | 无权限访问 API / 资源
  404         | NOT_FOUND               | NonRetryable | 资源不存在（如 GCS 文件）
  429         | RESOURCE_EXHAUSTED      | Retryable    | 配额超限/服务器过载/日限
  499         | CANCELLED               | NonRetryable | 客户端取消
  500         | UNKNOWN / INTERNAL      | Retryable    | 服务器内部错误/过载
  503         | UNAVAILABLE             | Retryable    | 服务暂时不可用
  504         | DEADLINE_EXCEEDED       | Retryable    | 请求超时（缩短 deadline 可能引起）
"""

from __future__ import annotations

from http import HTTPStatus
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)

# gRPC code → retryable 映射（Google API 标准错误码）
_GRPC_RETRYABLE_CODES: frozenset[int] = frozenset({
    4,   # DEADLINE_EXCEEDED     → timeout，重试可恢复
    8,   # RESOURCE_EXHAUSTED    → 配额超限，退避重试
    10,  # ABORTED               → 事务冲突，重试可恢复
    11,  # OUT_OF_RANGE          → 分页越界，重试可恢复
    13,  # INTERNAL              → 服务器内部错误
    14,  # UNAVAILABLE           → 服务暂时不可用
    2,   # UNKNOWN               → 可能是临时错误
})

# gRPC code → non-retryable
_GRPC_NON_RETRYABLE_CODES: frozenset[int] = frozenset({
    1,   # CANCELLED             → 客户端取消，重试无意义
    3,   # INVALID_ARGUMENT      → 请求参数非法
    5,   # NOT_FOUND             → 资源不存在
    6,   # ALREADY_EXISTS        → 资源已存在
    7,   # PERMISSION_DENIED     → 权限不足
    9,   # FAILED_PRECONDITION   → 前提条件不满足（如模型需白名单）
    12,  # UNIMPLEMENTED         → 方法未实现
    15,  # DATA_LOSS             → 数据丢失
    16,  # UNAUTHENTICATED       → 认证失败
})


def map_veo3_http_response_to_exception(
    *,
    status_code: int,
    body: dict[str, Any],
) -> RetryableProviderException | NonRetryableProviderException:
    """Map non-2xx HTTP responses onto hub provider exceptions.

    处理 HTTP-level 错误（REST API 调用失败）。
    """
    message = _extract_message(body) or f"Veo 3 upstream returned HTTP {status_code}"

    # --- 认证/权限错误（401 / 403）---
    if status_code in (HTTPStatus.UNAUTHORIZED, HTTPStatus.FORBIDDEN):
        return NonRetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
            status_code=status_code,
            upstream_error=body,
        )

    # --- 请求参数/资源不存在（400 / 404）---
    if status_code in (HTTPStatus.BAD_REQUEST, HTTPStatus.NOT_FOUND):
        return NonRetryableProviderException(
            message=message,
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status_code,
            upstream_error=body,
        )

    # --- 客户端取消（499）---
    if status_code == 499:
        return NonRetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            status_code=status_code,
            upstream_error=body,
        )

    # --- 配额超限（429）→ Retryable（退避重试）---
    if status_code == HTTPStatus.TOO_MANY_REQUESTS:
        return RetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_RATE_LIMITED,
            status_code=status_code,
            upstream_error=body,
        )

    # --- 服务端错误（500 / 503 / 504）→ Retryable---
    if 500 <= status_code <= 599:
        return RetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            status_code=status_code,
            upstream_error=body,
        )

    return NonRetryableProviderException(
        message=message,
        code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
        status_code=status_code,
        upstream_error=body,
    )


def map_veo3_grpc_code_to_exception(
    *,
    grpc_code: int,
    message: str,
) -> RetryableProviderException | NonRetryableProviderException:
    """Map a gRPC status code to a hub provider exception.

    处理 LRO 响应中 error.code（gRPC 标准码）。
    """
    if grpc_code in _GRPC_RETRYABLE_CODES:
        return RetryableProviderException(
            message=message or f"Veo 3 gRPC error code {grpc_code}",
            code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            status_code=None,
            upstream_error={"grpc_code": grpc_code, "message": message},
        )
    return NonRetryableProviderException(
        message=message or f"Veo 3 gRPC error code {grpc_code}",
        code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        status_code=None,
        upstream_error={"grpc_code": grpc_code, "message": message},
    )


def _extract_message(body: dict[str, Any]) -> str | None:
    error = body.get("error")
    if isinstance(error, dict):
        msg = error.get("message")
        if isinstance(msg, str) and msg:
            return msg
    msg = body.get("message")
    return msg if isinstance(msg, str) and msg else None


__all__ = [
    "map_veo3_http_response_to_exception",
    "map_veo3_grpc_code_to_exception",
]
