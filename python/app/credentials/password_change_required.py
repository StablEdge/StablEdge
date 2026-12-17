"""「首次登录强制改密」的 Sidecar 侧常量与判定（Q-91）。

UB 打开强制改密门禁且账号标志为真时，除改密 / refresh / logout / me / send_phone_code 外的请求
一律返回 HTTP 403（**不是 401**，会话仍然有效，不得失效租约、不得要求重新登录）。两种信封：

- UB 直连：``{"code": 4223, "message": ..., "data": {"error": "PASSWORD_CHANGE_REQUIRED", ...}}``；
- 经 DAB 转发：``{"detail": {"code": 4223, "error": "PASSWORD_CHANGE_REQUIRED", "dab_code": ...}}``。
  生产 DAB 只带 ``detail.code``，``error`` 可能缺失；``dab_code`` 固定为
  ``ENTITLEMENT_UNAVAILABLE``，**不参与判定**。

判定口径：HTTP 403，且业务码为 4223 或 ``error`` 精确等于 ``PASSWORD_CHANGE_REQUIRED``，满足其一即可，
以业务码为主。服务端开关只体现在是否下发这些信号上，Sidecar 不读、不缓存开关本身。

判定函数与 Rust ``src-tauri/src/credentials/password_change_required.rs`` 同口径；业务码与
``userbackend.rs`` 的常量区、前端 TS 常量同源，改动需三处同改。命中后对外一律报
``CREDENTIAL_PASSWORD_CHANGE_REQUIRED``（知识库工具报 ``KNOWLEDGE_PASSWORD_CHANGE_REQUIRED``），不归为额度不可用、
权限不足或登录过期。
"""

from __future__ import annotations

from typing import Any, Final

import httpx

from .lease import CODE_PASSWORD_CHANGE_REQUIRED

#: UB / DAB 信封里的业务码（UB 顶层 ``code``，DAB ``detail.code``）。
PASSWORD_CHANGE_REQUIRED_CODE: Final = 4223
#: UB ``data.error`` / DAB ``detail.error`` 的取值（精确匹配）。
ERROR_PASSWORD_CHANGE_REQUIRED: Final = "PASSWORD_CHANGE_REQUIRED"
#: 强制改密只以 403 出现；同码出现在其他状态上不算命中。
HTTP_FORBIDDEN: Final = 403

#: UB 包络把原因放在 ``data``，DAB（FastAPI）放在 ``detail``。
ENVELOPE_UB_CONTAINER: Final = "data"
ENVELOPE_DAB_CONTAINER: Final = "detail"
ENVELOPE_CODE_FIELD: Final = "code"
ENVELOPE_ERROR_FIELD: Final = "error"

#: 工具调用被强制改密拦下时交给模型 / 用户的说明。
PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE: Final = "需要先修改密码：请提示用户在桌面端完成改密后再试"


def _code_matches(container: Any) -> bool:
    code = container.get(ENVELOPE_CODE_FIELD) if isinstance(container, dict) else None
    return isinstance(code, int) and not isinstance(code, bool) and code == PASSWORD_CHANGE_REQUIRED_CODE


def _error_matches(container: Any) -> bool:
    return isinstance(container, dict) and container.get(ENVELOPE_ERROR_FIELD) == ERROR_PASSWORD_CHANGE_REQUIRED


def password_change_required_in(body: Any) -> bool:
    """响应体是否声明强制改密：UB 顶层 ``code`` / ``data.error``，或 DAB ``detail.code`` / ``detail.error``。"""
    if not isinstance(body, dict):
        return False
    if _code_matches(body) or _error_matches(body.get(ENVELOPE_UB_CONTAINER)):
        return True
    detail = body.get(ENVELOPE_DAB_CONTAINER)
    return _code_matches(detail) or _error_matches(detail)


def is_password_change_required_response(status: int, body: Any) -> bool:
    """403 且响应体声明强制改密（不看 ``dab_code``）。"""
    return status == HTTP_FORBIDDEN and password_change_required_in(body)


def is_password_change_required_http_response(response: httpx.Response) -> bool:
    """HTTP 响应是否为 403 + 4223：非 403 不解析响应体，响应体不是 JSON 时视为否。"""
    if response.status_code != HTTP_FORBIDDEN:
        return False
    try:
        body: Any = response.json()
    except ValueError:
        return False
    return password_change_required_in(body)


__all__ = [
    "CODE_PASSWORD_CHANGE_REQUIRED",
    "ENVELOPE_CODE_FIELD",
    "ENVELOPE_DAB_CONTAINER",
    "ENVELOPE_ERROR_FIELD",
    "ENVELOPE_UB_CONTAINER",
    "ERROR_PASSWORD_CHANGE_REQUIRED",
    "HTTP_FORBIDDEN",
    "PASSWORD_CHANGE_REQUIRED_CODE",
    "PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE",
    "is_password_change_required_http_response",
    "is_password_change_required_response",
    "password_change_required_in",
]
