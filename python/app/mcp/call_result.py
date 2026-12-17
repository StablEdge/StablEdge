"""``/secure/mcp/call`` 的返回：三态结果的数据结构与解析（宿主返回体 → :class:`McpCallResult`）。

网关客户端（``app.mcp.gateway``）负责发请求与失败分类，这里只管把返回体读成结果；
宿主返回里多出的未知字段一律忽略。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.mcp.approval_release_constants import SAFETY_AUTO_ALLOWED_KEY, SERVER_RULE_ALLOWED_KEY
from app.mcp.constants import APPROVAL_CARD_KEY, CALL_STATUS_APPROVAL_REQUIRED, CALL_STATUS_ERROR, CALL_STATUS_OK
from app.mcp.errors import LOCAL_MCP_PROTOCOL_ERROR
from app.mcp.gateway_errors import UNPARSEABLE_MESSAGE, error_code_of


@dataclass(frozen=True, slots=True)
class McpCallResult:
    status: str
    content: list[dict[str, Any]] = field(default_factory=list)
    structured: Any = None
    is_error: bool = False
    #: 宿主已截断结果（``truncated: true``），给模型的文本里要标明。
    truncated: bool = False
    #: 宿主 ``error_code``（sidecar 内部与 SSE 事件里沿用 ``code`` 这个名字）。
    code: str = ""
    message: str = ""
    #: ``approval_required`` 时宿主给的确认卡信息（server、scope、choices、annotations 等）。
    approval: dict[str, Any] = field(default_factory=dict)
    #: 对话安全档关，宿主没要审批直接执行了（审计 ``safety_off``）。
    safety_auto_allowed: bool = False
    #: 由服务器级「始终允许」放行（审计 ``server_rule``）。
    server_rule_allowed: bool = False


def call_error(code: str, message: str = "") -> McpCallResult:
    return McpCallResult(status=CALL_STATUS_ERROR, code=code, message=message)


def parse_call_result(data: Any) -> McpCallResult:
    if not isinstance(data, dict):
        return call_error(LOCAL_MCP_PROTOCOL_ERROR, UNPARSEABLE_MESSAGE)
    status = str(data.get("status") or "")
    if status == CALL_STATUS_APPROVAL_REQUIRED:
        # 宿主把卡片放在 ``approval`` 里（serde 内部标签 + 结构体变体）；早期分支是平铺的，兼容两种。
        card = data.get(APPROVAL_CARD_KEY)
        return McpCallResult(status=status, approval=dict(card) if isinstance(card, dict) else dict(data))
    if status == CALL_STATUS_ERROR:
        return call_error(error_code_of(data) or LOCAL_MCP_PROTOCOL_ERROR, str(data.get("message") or ""))
    if status != CALL_STATUS_OK:
        return call_error(LOCAL_MCP_PROTOCOL_ERROR, "宿主返回了未知的调用状态。")
    content = data.get("content")
    return McpCallResult(
        status=status,
        content=[dict(block) for block in content if isinstance(block, dict)] if isinstance(content, list) else [],
        structured=data.get("structured"),
        is_error=bool(data.get("is_error")),
        truncated=data.get("truncated") is True,
        safety_auto_allowed=data.get(SAFETY_AUTO_ALLOWED_KEY) is True,
        server_rule_allowed=data.get(SERVER_RULE_ALLOWED_KEY) is True,
    )
