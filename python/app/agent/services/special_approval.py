"""不受「安全确认」总开关控制、总要逐次确认的工具调用：判定与确认卡展示名。

- 浏览器登录态共享开关：决定用户 Cookie 是否对 agent 浏览器可见。
- ``subagent_tool(action="integration_apply", commit=true)``：把集成分支直接提交到用户当前分支（方案 §2.4.3）。
  无人值守时不弹卡，交给工具本身返回 ``apply_unattended``。
- ``conversation(action="create")``：新建一条普通对话并把任务转交过去。新对话会自己开跑、
  能自带沙箱与子代理，等于「再派一个会自己干活的 Agent」，所以**每次**都要用户当场点头，
  与权限档位无关（完全访问也弹）。无人值守时不弹卡，交给工具本身返回
  ``conversation_create_unattended``。判定在 ``tool_confirm``，拒绝 / 超时回执见 ``approval_denial``。
"""

from __future__ import annotations

from typing import Any

from app.agent.services.tool_protocol import is_browser_login_sharing_toggle, is_integration_commit
from app.agent.services.unattended_policy import is_unattended_metadata
from app.tools.conversation_constants import CONVERSATION_CREATE_ACTION_NAME, is_conversation_create

INTEGRATION_COMMIT_ACTION_NAME = "把集成分支提交到当前分支"
LOGIN_SHARING_ON_ACTION_NAME = "开启 agent 浏览器登录态共享"
LOGIN_SHARING_OFF_ACTION_NAME = "关闭 agent 浏览器登录态共享"


def integration_commit_needs_approval(tool_name: str, args: dict[str, Any], metadata: dict[str, Any]) -> bool:
    return is_integration_commit(tool_name, args) and not is_unattended_metadata(metadata)


def special_approval_display(tool_name: str, tool_input: Any) -> dict[str, Any] | None:
    """这几类调用的确认卡参数（补上 ``action_name``）；其它调用返回 ``None``。"""
    args = tool_input if isinstance(tool_input, dict) else {}
    if is_browser_login_sharing_toggle(tool_name, args):
        enabled = bool(args.get("enabled"))
        return {**args, "action_name": LOGIN_SHARING_ON_ACTION_NAME if enabled else LOGIN_SHARING_OFF_ACTION_NAME}
    if is_integration_commit(tool_name, args):
        return {**args, "action_name": INTEGRATION_COMMIT_ACTION_NAME}
    if is_conversation_create(tool_name, args):
        return {**args, "action_name": CONVERSATION_CREATE_ACTION_NAME}
    return None
