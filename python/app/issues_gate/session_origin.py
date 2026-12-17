"""审批卡的「发起方」标注（只展示，不改任何放行逻辑）。

是不是外部任务会话只由宿主推导（``/secure/issue/session-origin``，与执行封顶 ``exec_cap::derive_for``
同一口径），这里不取工具参数、不取模型给的任何字段。宿主说 Free 才不标；Capped、查不清、宿主不可达、
回包不认识一律标「外部任务会话发起」（fail closed）。标注里只放宿主给出的任务标题与链接（链接只留
http / https，前端再按纯文本渲染、再校验一次协议）。

调用点：``app.agent.nodes.tool_confirm.confirm_before_run`` 在构造确认卡展示参数后调
[`with_session_origin`]（Skill 安装 commit 卡）；``app.install_approval.ask.ask_install_approval`` 弹
安装审批卡前调（cli_install / mcp_install，这两个工具只在 commit 时弹卡）。权限与放行判定都不读这个字段。
"""

from __future__ import annotations

import logging
from typing import Any
from urllib.parse import urlsplit

from app.cli.install_constants import CLI_INSTALL_TOOL_NAME
from app.config import config
from app.mcp.install_constants import MCP_INSTALL_TOOL_NAME
from app.runtime.context import fs_scope_thread_id
from app.security_proxy.compat import loopback_client
from app.skills.constants import SKILL_INSTALL_ACTION_COMMIT, SKILL_INSTALL_TOOL_NAME

logger = logging.getLogger(__name__)

#: 宿主路由（``src-tauri/src/security/server/routes/issue_session_origin.rs``）。
SESSION_ORIGIN_ROUTE = "/secure/issue/session-origin"
SESSION_ORIGIN_TIMEOUT_SECONDS = 5.0

#: 审批卡输入里的字段名（前端 ``sessionOrigin.ts`` 同名）。
SESSION_ORIGIN_FIELD = "session_origin"
ORIGIN_EXTERNAL = "external"
ORIGIN_ISSUE_TITLE = "issue_title"
ORIGIN_ISSUE_LINK = "issue_link"
_LINK_SCHEMES = frozenset({"http", "https"})
_TITLE_MAX_CHARS = 200
#: 只在 commit 弹卡的安装工具：弹卡就是 commit 阶段，不看 ``action``。
_INSTALL_CARD_TOOLS = frozenset({CLI_INSTALL_TOOL_NAME, MCP_INSTALL_TOOL_NAME})

#: 查不清 / 宿主不可达：只标外部，不带标题。
UNKNOWN_EXTERNAL: dict[str, Any] = {ORIGIN_EXTERNAL: True}


def _safe_link(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    parts = urlsplit(value.strip())
    return value.strip() if parts.scheme.lower() in _LINK_SCHEMES and parts.netloc else None


def _title(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = "".join(ch for ch in value.strip() if ch.isprintable())[:_TITLE_MAX_CHARS]
    return cleaned or None


def parse_origin(data: Any) -> dict[str, Any] | None:
    """宿主回包 → 标注；``None`` 表示不标（只有宿主明确说不是外部）。认不出的回包按外部。"""
    if not isinstance(data, dict) or not isinstance(data.get(ORIGIN_EXTERNAL), bool):
        logger.warning("issues session-origin unrecognized reply type=%s", type(data).__name__)
        return dict(UNKNOWN_EXTERNAL)
    if not data[ORIGIN_EXTERNAL]:
        return None
    origin: dict[str, Any] = {ORIGIN_EXTERNAL: True}
    if title := _title(data.get(ORIGIN_ISSUE_TITLE)):
        origin[ORIGIN_ISSUE_TITLE] = title
        if link := _safe_link(data.get(ORIGIN_ISSUE_LINK)):
            origin[ORIGIN_ISSUE_LINK] = link
    return origin


async def _post(thread_id: str) -> Any:
    async with loopback_client() as client:
        resp = await client.post(
            f"{config.rust_security_url.rstrip('/')}{SESSION_ORIGIN_ROUTE}",
            json={"thread_id": thread_id},
            timeout=SESSION_ORIGIN_TIMEOUT_SECONDS,
        )
    if resp.is_error:
        raise RuntimeError(f"HTTP {resp.status_code}")
    return resp.json()


async def session_origin() -> dict[str, Any] | None:
    """当前会话的发起方标注；问不到按外部（不带标题）。"""
    try:
        data = await _post(fs_scope_thread_id() or "")
    except Exception as exc:  # noqa: BLE001 - 任何失败都按外部标注
        logger.warning("issues session-origin unreachable error=%s", type(exc).__name__)
        return dict(UNKNOWN_EXTERNAL)
    return parse_origin(data)


def needs_origin(tool_name: str, tool_input: Any) -> bool:
    """哪些审批卡要带发起方：Skill 安装 commit，以及 cli_install / mcp_install 的安装审批卡。"""
    if tool_name in _INSTALL_CARD_TOOLS:
        return True
    if tool_name != SKILL_INSTALL_TOOL_NAME or not isinstance(tool_input, dict):
        return False
    return str(tool_input.get("action") or "") == SKILL_INSTALL_ACTION_COMMIT


async def with_session_origin(tool_name: str, tool_input: Any, approval_input: Any) -> Any:
    """给需要的审批卡写上宿主判定的发起方；先清掉同名字段，模型给的值永远不进卡片。"""
    if not needs_origin(tool_name, tool_input) or not isinstance(approval_input, dict):
        return approval_input
    approval_input.pop(SESSION_ORIGIN_FIELD, None)
    origin = await session_origin()
    if origin is not None:
        approval_input[SESSION_ORIGIN_FIELD] = origin
    return approval_input
