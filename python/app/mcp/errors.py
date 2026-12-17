"""本地 MCP 错误码（前缀 ``LOCAL_MCP_``，与 DAB 托管 MCP 的 ``MCP_*`` 区分；设计 §14.1）。

宿主在 ``/secure/mcp/*`` 的 ``{status: "error", code, message}`` 里返回这些码；sidecar 只在
网关不可用、无人值守拦截、用户拒绝、取消这几处自己产出。
"""

from __future__ import annotations

LOCAL_MCP_DISABLED = "LOCAL_MCP_DISABLED"
LOCAL_MCP_POLICY_BLOCKED = "LOCAL_MCP_POLICY_BLOCKED"
LOCAL_MCP_SERVER_NOT_FOUND = "LOCAL_MCP_SERVER_NOT_FOUND"
LOCAL_MCP_TOOL_NOT_FOUND = "LOCAL_MCP_TOOL_NOT_FOUND"
LOCAL_MCP_UNTRUSTED = "LOCAL_MCP_UNTRUSTED"
LOCAL_MCP_CONFIG_INVALID = "LOCAL_MCP_CONFIG_INVALID"
LOCAL_MCP_START_FAILED = "LOCAL_MCP_START_FAILED"
LOCAL_MCP_START_TIMEOUT = "LOCAL_MCP_START_TIMEOUT"
LOCAL_MCP_SERVER_EXITED = "LOCAL_MCP_SERVER_EXITED"
LOCAL_MCP_SERVER_FAULTED = "LOCAL_MCP_SERVER_FAULTED"
LOCAL_MCP_PROTOCOL_ERROR = "LOCAL_MCP_PROTOCOL_ERROR"
LOCAL_MCP_INVALID_ARGUMENTS = "LOCAL_MCP_INVALID_ARGUMENTS"
LOCAL_MCP_TOOL_TIMEOUT = "LOCAL_MCP_TOOL_TIMEOUT"
LOCAL_MCP_CANCELLED = "LOCAL_MCP_CANCELLED"
LOCAL_MCP_APPROVAL_DENIED = "LOCAL_MCP_APPROVAL_DENIED"
LOCAL_MCP_APPROVAL_REQUIRED = "LOCAL_MCP_APPROVAL_REQUIRED"
LOCAL_MCP_RESULT_TOO_LARGE = "LOCAL_MCP_RESULT_TOO_LARGE"
LOCAL_MCP_CAPACITY = "LOCAL_MCP_CAPACITY"
LOCAL_MCP_TRANSPORT_UNSUPPORTED = "LOCAL_MCP_TRANSPORT_UNSUPPORTED"
# P2 / P3：sidecar 只透传宿主给的码，名称在此登记便于统一引用。
LOCAL_MCP_AUTH_REQUIRED = "LOCAL_MCP_AUTH_REQUIRED"
LOCAL_MCP_AUTH_FAILED = "LOCAL_MCP_AUTH_FAILED"
LOCAL_MCP_INSUFFICIENT_SCOPE = "LOCAL_MCP_INSUFFICIENT_SCOPE"
LOCAL_MCP_OAUTH_FAILED = "LOCAL_MCP_OAUTH_FAILED"
LOCAL_MCP_URL_BLOCKED = "LOCAL_MCP_URL_BLOCKED"
LOCAL_MCP_ELICITATION_DECLINED = "LOCAL_MCP_ELICITATION_DECLINED"
# 远程 mTLS 客户端证书：纯本机配置问题，模型帮不上忙，细节（文件名）不给模型。
LOCAL_MCP_CLIENT_CERT_UNREADABLE = "LOCAL_MCP_CLIENT_CERT_UNREADABLE"
LOCAL_MCP_CLIENT_CERT_INVALID = "LOCAL_MCP_CLIENT_CERT_INVALID"
# Agent 安装（mcp_install）：配置是模型自己写的，细节必须给模型才能改对，都不进 MODEL_HIDDEN_CODES。
LOCAL_MCP_INSTALL_SECRET_PLAINTEXT = "LOCAL_MCP_INSTALL_SECRET_PLAINTEXT"
LOCAL_MCP_INSTALL_TOKEN_EXPIRED = "LOCAL_MCP_INSTALL_TOKEN_EXPIRED"
LOCAL_MCP_INSTALL_UNATTENDED_DENIED = "LOCAL_MCP_INSTALL_UNATTENDED_DENIED"
LOCAL_MCP_INSTALL_DENIED = "LOCAL_MCP_INSTALL_DENIED"
#: Q398（永久规则）：外部任务会话不能安装 MCP 服务器（宿主在登记审批与 commit 两处按来源拒绝，非 Free 一律拒绝；不可重试）。
LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED = "LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED"
#: Q359：Agent 安装的 draft 带了 ``cwd`` / ``envFile``（只能由用户手工配置），宿主 preview 整体拒绝；
#: message 写明服务器与字段，原样给模型，不可重试（``app.install_approval.rejection``）。
LOCAL_MCP_INSTALL_FIELD_FORBIDDEN = "LOCAL_MCP_INSTALL_FIELD_FORBIDDEN"

#: 不给模型看细节的码（§14.1「给模型：否」）：只回一句通用说明。
MODEL_HIDDEN_CODES: frozenset[str] = frozenset(
    {
        LOCAL_MCP_CONFIG_INVALID,
        LOCAL_MCP_CANCELLED,
        LOCAL_MCP_TRANSPORT_UNSUPPORTED,
        LOCAL_MCP_OAUTH_FAILED,
        LOCAL_MCP_URL_BLOCKED,
        LOCAL_MCP_CLIENT_CERT_UNREADABLE,
        LOCAL_MCP_CLIENT_CERT_INVALID,
    }
)

#: 宿主不可用（连接失败、5xx、路由不存在）时 sidecar 回给模型的码。
GATEWAY_UNAVAILABLE_CODE = LOCAL_MCP_DISABLED

_HIDDEN_MESSAGE = "该 MCP 连接器当前无法使用，请让用户在「能力中心 › MCP」检查配置。"
_CANCELLED_MESSAGE = "调用已取消。"
_UNATTENDED_MESSAGE = (
    "无人值守运行中，工具 {tool} 不在本任务的 MCP 白名单内，未执行。"
    "需要它时请在任务的工具白名单里加上 mcp:<server>/<tool>。"
)
_DENIED_MESSAGE = "用户拒绝了这次 MCP 工具调用（{tool}）。不要换个名字或参数重试同一操作。"
_DENIED_NOTE = "用户备注：{note}"


def error_text(code: str, message: str = "") -> str:
    """回给模型的错误文本：``Error: <code>: <message>``；不给模型看细节的码只回通用说明。"""
    if code == LOCAL_MCP_CANCELLED:
        return f"Error: {code}: {_CANCELLED_MESSAGE}"
    if code in MODEL_HIDDEN_CODES:
        return f"Error: {code}: {_HIDDEN_MESSAGE}"
    detail = message.strip()
    return f"Error: {code}: {detail}" if detail else f"Error: {code}"


def unattended_required_text(tool_name: str) -> str:
    return error_text(LOCAL_MCP_APPROVAL_REQUIRED, _UNATTENDED_MESSAGE.format(tool=tool_name))


def denied_text(tool_name: str, note: str = "") -> str:
    message = _DENIED_MESSAGE.format(tool=tool_name)
    if note:
        message = f"{message}\n{_DENIED_NOTE.format(note=note)}"
    return error_text(LOCAL_MCP_APPROVAL_DENIED, message)
