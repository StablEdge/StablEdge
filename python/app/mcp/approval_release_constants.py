"""MCP 调用不经确认卡就放行的常量：等待中的卡被自动放行（B3）、对话安全档关时宿主直接放行，
以及安全档关仍要弹卡时卡片上的原因。

``constants.py`` 已到常量文件行数上限，单独成文件。
"""

from __future__ import annotations

from app.mcp.constants import DECISION_ALWAYS_SERVER, DECISION_ALWAYS_TOOL, DECISION_THREAD

#: 宿主会留下放行记录的选择：生效后唤醒同对话同服务器还在等的卡复查（``nudge_waiting_cards``）。
RELEASING_DECISIONS: frozenset[str] = frozenset({DECISION_THREAD, DECISION_ALWAYS_TOOL, DECISION_ALWAYS_SERVER})

#: 宿主 call 结果与 ``mcp_tool_finished`` 帧共用的键：对话安全档为「不进行安全确认」，宿主没要审批直接执行
#: （审计 ``safety_off``）。只为 true 时携带；前端工具卡据此标「未开安全确认，自动放行」。
SAFETY_AUTO_ALLOWED_KEY = "safety_auto_allowed"
#: 同上两处共用：由服务器级「始终允许此服务器全部工具」放行（审计 ``server_rule``），工具卡标「按服务器放行」。
SERVER_RULE_ALLOWED_KEY = "server_rule_allowed"

#: 宿主确认卡与前端卡片共用的键：安全档关仍要问的原因（企业策略 ask / 用户自己的 ask 规则）。
ASK_REASON_KEY = "ask_reason"
ASK_REASONS: frozenset[str] = frozenset({"policy_ask", "server_requires", "user_ask_rule"})
