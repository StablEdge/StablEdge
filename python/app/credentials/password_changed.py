"""「他处改密导致本机会话失效」的 Sidecar 侧契约（内测问题 0077）。

userbackend 在用户改密 / 管理员重置密码后撤销该账号的其他会话。被撤销的 token 经 DAB
访问时，DAB 原样透传 UB 的 401：``{"detail": {"code": 401, "message": "token revoked",
"error": "PASSWORD_CHANGED"}}``（UB 直连形状是 ``{"code": 401, "data": {"error": ...}}``）。

本模块只认 ``PASSWORD_CHANGED`` 这一个精确值，并把它折叠成与宿主同形的
``CREDENTIAL_SESSION_INVALID`` 错误：message 里带 ``error=PASSWORD_CHANGED`` 标记，前端据此
走与 4219 / 4220 相同的单飞登出，提示「密码已修改，请重新登录」。与 Rust
``src-tauri/src/credentials/password_changed.rs``、前端 ``src/api/auth/passwordChanged.ts`` 同源，
改动需同步三处。其余 401 不在这里处理，保持原逻辑。
"""

from __future__ import annotations

from typing import Any, Final

import httpx

from .lease import CODE_SESSION_INVALID, CredentialLeaseError

#: 响应体 ``detail.error`` / ``data.error`` 的取值。
ERROR_PASSWORD_CHANGED: Final = "PASSWORD_CHANGED"

HTTP_UNAUTHORIZED: Final = 401
#: 携带原因的容器：DAB（FastAPI）放在 ``detail``，UB 包络放在 ``data``。
_REASON_CONTAINERS: Final = ("detail", "data")
_REASON_FIELD: Final = "error"

#: 与 Rust ``LeaseError::SessionInvalid`` 的 Display 前缀、``invalidated_detail()`` 保持一致。
_SESSION_INVALID_PREFIX: Final = "credential session is no longer valid"
PASSWORD_CHANGED_DETAIL: Final = (
    f"code={HTTP_UNAUTHORIZED} status={HTTP_UNAUTHORIZED}: "
    f"error={ERROR_PASSWORD_CHANGED}: password changed, please log in again"
)

#: 工具调用失败时交给模型 / 用户的说明。
PASSWORD_CHANGED_TOOL_MESSAGE: Final = "登录已失效（密码已修改），请重新登录后再试"


def password_changed_in(body: Any) -> bool:
    """响应体是否声明「密码已修改」（``detail.error`` / ``data.error`` 精确匹配）。"""
    if not isinstance(body, dict):
        return False
    for key in _REASON_CONTAINERS:
        container = body.get(key)
        if isinstance(container, dict) and container.get(_REASON_FIELD) == ERROR_PASSWORD_CHANGED:
            return True
    return False


def is_password_changed_response(status: int, body: Any) -> bool:
    """401 且响应体声明「密码已修改」。"""
    return status == HTTP_UNAUTHORIZED and password_changed_in(body)


def is_password_changed_http_response(response: httpx.Response) -> bool:
    """HTTP 响应是否为 401 + 「密码已修改」：非 401 不解析响应体，响应体不是 JSON 时视为否。"""
    if response.status_code != HTTP_UNAUTHORIZED:
        return False
    try:
        body: Any = response.json()
    except ValueError:
        return False
    return password_changed_in(body)


def password_changed_error() -> CredentialLeaseError:
    """与宿主同形的会话失效错误：不可重试，需要重新登录。"""
    return CredentialLeaseError(
        CODE_SESSION_INVALID,
        f"{_SESSION_INVALID_PREFIX}: {PASSWORD_CHANGED_DETAIL}",
        retryable=False,
        requires_reauth=True,
        status=HTTP_UNAUTHORIZED,
    )


__all__ = [
    "ERROR_PASSWORD_CHANGED",
    "HTTP_UNAUTHORIZED",
    "PASSWORD_CHANGED_DETAIL",
    "PASSWORD_CHANGED_TOOL_MESSAGE",
    "is_password_changed_http_response",
    "is_password_changed_response",
    "password_changed_error",
    "password_changed_in",
]
