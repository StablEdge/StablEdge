"""Task Builder 的 shell 确认档位归属哪个面（从 `tool_confirm` 拆出）。

任务画布副驾与对话页「任务」档共用 task_builder 管线，但 shell 的确认节奏归属不同：

- **任务画布副驾**：面板上有「Shell 执行确认」档位（auto / once / always），请求里总会
  显式带上 ``task_builder_shell_policy``。
  - ``always``（每条确认）是用户在面板上明确选的：不受安全确认总开关影响，也不许本轮放行。
  - ``once`` 跟随总开关：开关打开时首条命令弹卡、卡上可按类放行；开关关掉不弹。
  - ``auto`` 不弹卡。
- **对话页任务档**：界面没有档位控件，请求里不带档位（宿主与 sidecar 都按「未设置」透传）。
  它只是普通对话里的一档，shell 确认与 Agent 模式走同一套判定：受总开关管，可被
  「本轮都允许命令执行」/「本轮全部允许」在本轮内买断。

修复前缺省档位在宿主和 sidecar 都回落 always，对话页任务档于是被当成画布的 always：
关了安全确认每条命令照样弹卡；卡上点「本轮都允许」也记不上账，下一条命令又弹。
"""

from __future__ import annotations

from typing import Any

from app.agent.services.tool_protocol import is_terminal_execute
from app.task_builder.constants import (
    SHELL_POLICY_ALWAYS,
    normalize_shell_policy,
    shell_policy_requires_approval,
)

#: 运行时 metadata 键（由 `tool_node` 写入）。
META_TASK_BUILDER = "task_builder"
META_TASK_BUILDER_MULTI_TASK = "task_builder_multi_task"
META_TASK_BUILDER_SHELL_POLICY = "task_builder_shell_policy"


def builder_shell_policy_applies(metadata: dict[str, Any]) -> bool:
    """本轮是否由 builder 的 shell 档位管确认节奏：只有显式下发了档位的 builder 才是。"""
    return bool(metadata.get(META_TASK_BUILDER)) and bool(metadata.get(META_TASK_BUILDER_SHELL_POLICY))


def builder_shell_gate(
    tool_name: str, args: dict[str, Any], metadata: dict[str, Any], safety_enabled: bool
) -> tuple[bool, str, bool]:
    """返回 ``(是否 builder 档位管的 shell, 档位, 档位是否强制弹卡)``。

    只有显式 ``always`` 无视总开关强制弹卡；``once`` 在开关打开时才强制。不归档位管的调用
    （对话页任务档、普通对话、非 execute 的终端动作）返回 ``(False, 档位, False)``，由通用
    安全确认判定接手。
    """
    policy = normalize_shell_policy(metadata.get(META_TASK_BUILDER_SHELL_POLICY))
    is_shell = builder_shell_policy_applies(metadata) and is_terminal_execute(tool_name, args)
    forced = policy == SHELL_POLICY_ALWAYS or (safety_enabled and shell_policy_requires_approval(policy))
    return is_shell, policy, is_shell and forced
