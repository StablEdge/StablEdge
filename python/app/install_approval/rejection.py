"""cli_install / mcp_install 被宿主拒绝时给模型的回执（Q359，写法同 ``app.skills.install_approval``）。

宿主有三类「不该再试」的拒绝，只回 ``{code, message, retryable, reason?}``（票据核验是 403
``GatewayError``，来源 / 封顶拒绝是 commit 的业务错误形状）：

- 审批票据核验 / 登记被拒：``LOCAL_CLI_INSTALL_APPROVAL_*`` / ``LOCAL_MCP_INSTALL_APPROVAL_*``
  （宿主 ``security/approval_ticket`` 按 kind 选码；按 ``_INSTALL_APPROVAL_`` 段识别，宿主换前缀也认得）；
- 外部任务会话不能登记 MCP：``LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED``；
- Agent 安装带了只能由用户手工配置的字段（``cwd`` / ``envFile``）：``LOCAL_MCP_INSTALL_FIELD_FORBIDDEN``，
  宿主 message 写明哪台服务器的哪个字段，原样交给模型（:data:`MESSAGE_PASSTHROUGH_CODES`）；
- 外部任务会话执行封顶：``ISSUE_EXEC_CAP_DENIED``（cli install commit 走 ``exec_cap::guard``）。

只给码的话模型常会换个参数再提交，结果还是被拒；所以这里原样带上码，并附「为什么、要不要重试」。
所有这类拒绝都不可重试（``retryable=false``）。纯 Python，不 import langchain。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from app.cli.errors import LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED
from app.issues_gate.constants import CAP_DENIED_HINT, ISSUE_EXEC_CAP_DENIED
from app.mcp.errors import LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED, LOCAL_MCP_INSTALL_FIELD_FORBIDDEN

#: 票据错误码里的固定段（``LOCAL_CLI_INSTALL_APPROVAL_DENIED`` 等）。
APPROVAL_CODE_MARKER = "INSTALL_APPROVAL_"
#: 宿主 GatewayError 用 ``code``，安装业务错误用 ``error_code``，两种都认。
_CODE_KEYS = ("code", "error_code")
FIELD_REASON = "reason"
FIELD_HINT = "hint"

_NO_RETRY = "不要重试本次提交（原样或改参数重试都会被同样拒绝）。"
_REPREVIEW = "确需安装时重新 preview，由用户在审批卡上再次批准。"

#: 按票据错误码的末段给提示（``…_INSTALL_APPROVAL_<SUFFIX>``）。
APPROVAL_SUFFIX_HINTS: dict[str, str] = {
    "DENIED": f"用户已拒绝本次安装。{_NO_RETRY}如果确实需要，先向用户说明理由，由用户决定。",
    "PENDING": f"用户还没有对审批卡作答。{_NO_RETRY}",
    "REPLAYED": f"这次批准已经用过或已作废，每次批准只对一次提交有效。{_NO_RETRY}{_REPREVIEW}",
    "EXPIRED": f"批准已过期。{_NO_RETRY}{_REPREVIEW}",
    "MISSING": f"宿主没有找到本次提交对应的批准。{_NO_RETRY}{_REPREVIEW}",
    "THREAD_MISMATCH": f"提交的对话与用户批准时不同，批准已作废。{_NO_RETRY}请在原对话里重新 preview 并确认。",
    "TOKEN_MISMATCH": f"提交的 preview_token 与用户批准时不同，批准已作废。{_NO_RETRY}{_REPREVIEW}",
    "CANDIDATES_MISMATCH": f"要安装的内容与用户批准时看到的不一致，批准已作废。{_NO_RETRY}{_REPREVIEW}",
    "PREVIEW_MISSING": "宿主找不到对应的预览（可能已过期或已用过）。请重新 preview，并原样使用返回的 preview_token。",
    "DUPLICATE": f"这次调用的审批已经登记过。{_NO_RETRY}",
    "INVALID": f"审批编号或登记参数不符合宿主要求，宿主拒绝登记。{_NO_RETRY}请向用户说明情况。",
    "SCOPE_MISMATCH": f"审批编号与当前对话不匹配，宿主拒绝登记。{_NO_RETRY}请向用户说明情况。",
    "FIELD_REQUIRED": "审批登记缺少 preview_token 或对话信息。请先 preview，再原样带上返回的 preview_token 提交。",
}

#: 不是票据码、但同样不可重试的宿主拒绝。
FIXED_CODE_HINTS: dict[str, str] = {
    LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED: (
        "外部任务会话不能添加 MCP 连接器，宿主已拒绝。"
        f"{_NO_RETRY}请告诉用户：需要这个 MCP 连接器的话，由用户在自己的对话里添加，或在「能力中心 › MCP」里添加。"
    ),
    ISSUE_EXEC_CAP_DENIED: f"{CAP_DENIED_HINT}。{_NO_RETRY}",
    LOCAL_MCP_INSTALL_FIELD_FORBIDDEN: (
        f"{_NO_RETRY}这些字段只能由用户在「能力中心 › MCP」里手工配置；"
        "请去掉它们后再 preview，并告诉用户需要自己补上哪些字段。"
    ),
    LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED: (
        f"外部任务会话不能安装命令行工具。{_NO_RETRY}"
        "请告诉用户：在本机对话里安装，或在「能力中心 › 命令行工具」里安装。"
    ),
}

#: 宿主 message 原样放在提示前面给模型的码（message 里有服务器名与字段名，模型靠它改对）。
MESSAGE_PASSTHROUGH_CODES: frozenset[str] = frozenset({LOCAL_MCP_INSTALL_FIELD_FORBIDDEN})

FALLBACK_HINT = f"宿主拒绝了这次安装，需要用户确认。{_NO_RETRY}请向用户说明情况。"


def _code_of(data: Mapping[str, Any]) -> str:
    for key in _CODE_KEYS:
        value = data.get(key)
        if isinstance(value, str) and value:
            return value
    return ""


def is_rejection_code(code: str) -> bool:
    return code in FIXED_CODE_HINTS or APPROVAL_CODE_MARKER in code


def host_rejection(data: Any) -> tuple[str, str | None] | None:
    """宿主回包是不可重试的拒绝时返回 ``(code, reason)``；否则 None（按原路径处理）。"""
    if not isinstance(data, Mapping):
        return None
    code = _code_of(data)
    if not is_rejection_code(code):
        return None
    reason = data.get(FIELD_REASON)
    return code, reason if isinstance(reason, str) and reason else None


def rejection_hint(code: str) -> str:
    if code in FIXED_CODE_HINTS:
        return FIXED_CODE_HINTS[code]
    _, _, suffix = code.partition(APPROVAL_CODE_MARKER)
    return APPROVAL_SUFFIX_HINTS.get(suffix, FALLBACK_HINT)


def rejection_receipt(code: str, reason: str | None = None, message: str = "") -> str:
    """给模型的回执：首行 ``Error: <code>: <提示> (retryable=false)``，第二行是结构化字段。

    :data:`MESSAGE_PASSTHROUGH_CODES` 里的码把宿主 *message* 原样放在提示前面。
    """
    hint = rejection_hint(code)
    detail = message.strip()
    if code in MESSAGE_PASSTHROUGH_CODES and detail:
        hint = f"{detail} {hint}"
    fields: dict[str, Any] = {"code": code, "retryable": False, FIELD_HINT: hint}
    if reason:
        fields[FIELD_REASON] = reason
    head = f"Error: {code}: {hint} (retryable=false)"
    return f"{head}\n{json.dumps({'error': fields}, ensure_ascii=False)}"
