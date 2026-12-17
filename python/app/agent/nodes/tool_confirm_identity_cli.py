"""带本人身份 CLI（飞书 ``lark-cli`` / 钉钉 ``dws`` / GitLab ``glab`` 等）在确认门里的写操作确认卡（0.4.7 P3 §3.3）。

判定是数据（``app.cli.identity_rules``），这里不认供应商名：
- 禁用子命令（``auth logout``、``config set``、Agent 自加 ``--yes`` …）：不弹卡直接拒（宿主网关同样拒）；
- 写操作（发消息、审批、``glab api -X POST`` …）：安全确认开关开着时逐次弹高风险卡，只单次有效，不进
  「本次始终允许」/「本轮全部允许」；开关关着、或无人值守时不强制出卡，照通用规则走（用户 11-26 Q-207
  选乙，维护者转达）——无人值守仍受该次运行的权限档约束；
- 只读：照通用规则走。
外部会话（IM 渠道 / 远程控制 / 外部任务）由宿主 shell / terminal 网关按程序名整条拒，不在这里判。
"""

from __future__ import annotations

from typing import Any

from app.agent.services.tool_protocol import TERMINAL_TOOL, canonical_tool_identity, deferred_target
from app.agent.services.unattended_policy import is_unattended_metadata
from app.cli.errors import LOCAL_CLI_SUBCOMMAND_DENIED, error_text
from app.cli.identity_classify import VERDICT_DENIED, VERDICT_NONE, VERDICT_WRITE, classify
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME
from app.tools.shell_schema import TERMINAL_ACTION_EXECUTE, TERMINAL_ACTION_WRITE

#: 确认卡上的风险说明（zh-CN）。
WRITE_RISK_REASON = "这条命令会用你本人的平台账号身份写入（发消息、审批、改工单等），对方可见、可能无法撤回"
SUBCOMMAND_DENIED_MESSAGE = (
    "这个子命令（或加 --yes / -y 跳过 CLI 自己的确认）不允许由 Agent 执行；需要时请用户自己在终端里操作"
)

_COMMAND_FIELDS = {TERMINAL_ACTION_EXECUTE: "command", TERMINAL_ACTION_WRITE: "input"}


def command_text(tool_name: str, args: dict[str, Any]) -> str:
    """终端 execute 的 ``command`` / write 的 ``input``；其它工具为空串。"""
    if (target := deferred_target(args) if tool_name == CALL_DEFERRED_TOOL_NAME else None) is not None:
        return command_text(*target)
    canonical, action = canonical_tool_identity(tool_name, args)
    field = _COMMAND_FIELDS.get(action) if canonical == TERMINAL_TOOL else None
    return str(args.get(field) or "") if field else ""


def verdict(tool_name: str, args: dict[str, Any]) -> str:
    command = command_text(tool_name, args)
    return classify(command) if command.strip() else VERDICT_NONE


def is_write(tool_name: str, args: dict[str, Any]) -> bool:
    return verdict(tool_name, args) == VERDICT_WRITE


def forced(tool_name: str, args: dict[str, Any], metadata: dict[str, Any]) -> bool:
    """写操作在安全确认开关开着、且有人值守时必须弹卡（不看通用规则）。"""
    if not bool(metadata.get("agent_safety_confirmation_enabled", True)) or is_unattended_metadata(metadata):
        return False
    return is_write(tool_name, args)


def blocked(tool_name: str, args: dict[str, Any], metadata: dict[str, Any]) -> str:
    """不弹卡直接拒的情形（只有禁用子命令）；返回非空即工具回执。"""
    del metadata  # 无人值守写不再拒（Q-207 乙），参数留给调用方统一签名
    if verdict(tool_name, args) == VERDICT_DENIED:
        return error_text(LOCAL_CLI_SUBCOMMAND_DENIED, SUBCOMMAND_DENIED_MESSAGE)
    return ""


def decorate(tool_name: str, args: dict[str, Any], event_extra: dict[str, Any]) -> bool:
    """写操作的确认卡标高风险并写明原因；返回是否为写（调用方据此只单次有效）。"""
    if not is_write(tool_name, args):
        return False
    event_extra["risk_level"] = "high"
    event_extra.setdefault("risk_reason", WRITE_RISK_REASON)
    return True
