"""确认卡回归测试的共用夹具：真实 `ToolPermissionManager` + 记下每张派发出去的卡。

只 patch 「把卡推给前端」这一步（`dispatch`），放行记账、本轮翻篇与
确认门判定都走真实代码——task 模式「关了安全确认还弹卡 / 点了本轮放行还弹卡」这类
回归，只有让记账键真的写进去、再真的读出来才测得到。
"""

from __future__ import annotations

from contextlib import ExitStack
from dataclasses import dataclass, field
from typing import Any
from unittest.mock import patch

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.nodes.tool_confirm_builder_shell import (
    META_TASK_BUILDER,
    META_TASK_BUILDER_MULTI_TASK,
    META_TASK_BUILDER_SHELL_POLICY,
)
from app.agent.services import tool_permissions
from app.agent.services.tool_permissions import (
    SESSION_SCOPE_CATEGORY,
    SESSION_SCOPE_TURN,
    ToolPermissionManager,
)

THREAD_ID = "thread-task-mode"
SAFETY_KEY = "agent_safety_confirmation_enabled"

#: 对话页「任务」档：前端映射成 ``task_builder=true`` + ``multi_task``，不带 shell 档位。
MODE_TASK = "task"
#: 对照组：普通 Agent 对话。
MODE_AGENT = "agent"
#: 任务画布副驾：单任务 builder，面板档位缺省 always。
MODE_CANVAS = "canvas"

MODE_METADATA: dict[str, dict[str, Any]] = {
    MODE_TASK: {"chat_mode": "agent", META_TASK_BUILDER: True, META_TASK_BUILDER_MULTI_TASK: True},
    MODE_AGENT: {"chat_mode": "agent", META_TASK_BUILDER: False, META_TASK_BUILDER_MULTI_TASK: False},
    MODE_CANVAS: {
        "chat_mode": "agent",
        META_TASK_BUILDER: True,
        META_TASK_BUILDER_MULTI_TASK: False,
        META_TASK_BUILDER_SHELL_POLICY: "always",
    },
}

#: 卡片作答方式：拒绝 / 允许本次 / 本轮都允许该类 / 本轮全部允许。
ANSWER_DENY = "deny"
ANSWER_ONCE = "once"
ANSWER_CATEGORY = SESSION_SCOPE_CATEGORY
ANSWER_TURN = SESSION_SCOPE_TURN


def metadata_for(mode: str, *, safety: bool, thread_id: str = THREAD_ID, **extra: Any) -> dict[str, Any]:
    """tool_node 组装的运行时 metadata（只含确认门会读的键）。"""
    return {"thread_id": thread_id, SAFETY_KEY: safety, **MODE_METADATA[mode], **extra}


@dataclass
class CardRecorder:
    """派发出去的卡都记在 ``cards``；``answer`` 决定下一张卡怎么答。"""

    manager: ToolPermissionManager = field(default_factory=ToolPermissionManager)
    cards: list[dict[str, Any]] = field(default_factory=list)
    answer: str = ANSWER_DENY

    async def _dispatch(self, _name: str, event: dict[str, Any], **_kwargs) -> None:
        self.cards.append(event)
        approved = self.answer != ANSWER_DENY
        session_wide = self.answer in (ANSWER_CATEGORY, ANSWER_TURN)
        scope = ANSWER_TURN if self.answer == ANSWER_TURN else ANSWER_CATEGORY
        self.manager.submit_approval_with_tool(
            str(event["approval_id"]),
            approved,
            str(event["tool_name"]),
            session_wide=session_wide,
            session_scope=scope,
        )

    def patches(self) -> ExitStack:
        stack = ExitStack()
        stack.enter_context(patch.object(tool_permissions, "dispatch", self._dispatch))
        stack.enter_context(patch("app.agent.nodes.tool_confirm.permission_manager", self.manager))
        stack.enter_context(patch("app.agent.nodes.tool_confirm_skill.permission_manager", self.manager))
        stack.enter_context(patch("app.agent.nodes.tool_confirm_sealed.permission_manager", self.manager))
        stack.enter_context(patch("app.agent.nodes.tool_confirm_schedule.permission_manager", self.manager))
        return stack

    async def run(self, tool_name: str, args: dict[str, Any], metadata: dict[str, Any], call_id: str) -> str:
        """跑一次确认门，返回阻断回执（空串 = 放行）。"""
        with self.patches():
            result = await confirm_before_run(tool_name, dict(args), call_id, metadata, {"metadata": {}})
        return result.blocked_message
