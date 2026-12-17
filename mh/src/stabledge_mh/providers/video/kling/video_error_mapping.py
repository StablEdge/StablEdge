"""Kling upstream error mapping.

Kling 错误码范围划分：
  1000-1004  身份验证失败（空/非法/未生效/已失效） → NonRetryable
  1100-1104  账户异常（欠费/资源包用完/无权限）   → NonRetryable
  1200-1203  参数非法                               → NonRetryable
  1300-1301  平台策略/内容安全                      → NonRetryable（需修改请求内容）
  1302-1303  频率限制/并发限制                      → Retryable（退避重试）
  1304      IP白名单策略                            → NonRetryable（需联系客服）
  5000       内部错误                                → Retryable
  5001       服务器不可用（维护中）                   → Retryable
  5002       超时/积压                               → Retryable
"""

from __future__ import annotations

from http import HTTPStatus
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)


def map_kling_response_to_exception(
    *,
    status_code: int,
    body: dict[str, Any],
) -> RetryableProviderException | NonRetryableProviderException:
    """Map non-2xx Kling responses onto hub provider exceptions."""
    message = _extract_message(body) or f"Kling upstream returned HTTP {status_code}"
    biz_code = _extract_biz_code(body)

    # --- 认证失败（401 + 1000-1004）---
    if status_code == HTTPStatus.UNAUTHORIZED:
        return NonRetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
            status_code=status_code,
            upstream_error=body,
        )

    # --- 资源无权限（403 + 1103）---
    if status_code == HTTPStatus.FORBIDDEN:
        return NonRetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
            status_code=status_code,
            upstream_error=body,
        )

    # --- 429 需要按业务码区分 ---
    if status_code == HTTPStatus.TOO_MANY_REQUESTS:
        if biz_code is not None and biz_code in (1302, 1303):
            # 1302: API请求过快 → Retryable（退避重试）
            # 1303: 并发/QPS超出资源包限制 → Retryable（退避重试）
            return RetryableProviderException(
                message=message,
                code=ErrorCodeEnum.PROVIDER_RATE_LIMITED,
                status_code=status_code,
                upstream_error=body,
            )
        # 1100-1104: 账户异常/欠费/资源包用完 → NonRetryable
        # 1304: IP白名单策略 → NonRetryable（需联系客服）
        return NonRetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_RATE_LIMITED,
            status_code=status_code,
            upstream_error=body,
        )

    # --- 参数非法（400 + 1200-1203）---
    if status_code == HTTPStatus.BAD_REQUEST and biz_code is not None:
        if 1200 <= biz_code <= 1203:
            return NonRetryableProviderException(
                message=message,
                code=ErrorCodeEnum.VALIDATION_ERROR,
                status_code=status_code,
                upstream_error=body,
            )
        # 1300: 触发平台策略 → NonRetryable（需修改请求内容）
        # 1301: 触发内容安全策略 → NonRetryable（需修改输入）
        if 1300 <= biz_code <= 1301:
            return NonRetryableProviderException(
                message=message,
                code=ErrorCodeEnum.IMAGE_CONTENT_FILTERED,
                status_code=status_code,
                upstream_error=body,
            )

    # --- 服务端错误（500/503/504）---
    if 500 <= status_code <= 504:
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


def _extract_message(body: dict[str, Any]) -> str | None:
    message = body.get("message")
    if isinstance(message, str) and message:
        return message
    return None


def _extract_biz_code(body: dict[str, Any]) -> int | None:
    """Extract Kling business code from response body.

    Kling 响应格式：{"code": 0, "message": "success", "data": {...}}
    错误时 code 为非 0 值。
    """
    raw = body.get("code")
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return int(raw)
    return None


__all__ = ["map_kling_response_to_exception"]
