"""技能授权集在一轮工具循环里的存活性。

`skill_allowed_tools` 非空是两道闸的前提:`tool_confirm` 对白名单外的工具要用户
确认,`_run_one` 据此硬拦未授权的 `plugin_worker`。它曾经按**本批次**是否出现
`skill(load)` 来重算,于是插件绑定在轮首写入的授权集会被紧随其后的第一批普通
工具调用抹掉——两道闸随之全开,`<tool_permission_hint>` 也跟着从 system prompt
里消失(同一轮内的缓存断点)。这里直接驱动整个 tool_node 验证它不再被抹掉。
"""

from __future__ import annotations

import unittest
from unittest.mock import patch

from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services.mode_policy import MODE_AGENT
from app.agent.services.tool_permissions import permission_manager
from app.config import config as app_config
from app.primitives.messages import AIMessage
from app.primitives.tools import StructuredTool
from app.skills.constants import SKILL_ACTION_LOAD
from app.skills.registry import SkillMetadata, SkillRegistry


def _tool(name: str) -> StructuredTool:
    async def _run(**kwargs) -> str:  # noqa: ARG001
        return "ok"

    return StructuredTool.from_function(coroutine=_run, name=name, description="fake")


def _registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="pptx",
            description="PPTX skill",
            source_path="/tmp/pptx",
            allowed_tools=["office_pptx"],
        )
    )
    return registry


def _state(tool_name: str, args: dict, allowed: list[str]) -> dict:
    return {
        "messages": [
            AIMessage(
                content="",
                tool_calls=[{"name": tool_name, "id": "c1", "args": args}],
            )
        ],
        "tool_results": [],
        "skill_allowed_tools": allowed,
        "active_skills": [],
        "invoked_skills": {},
        "chat_mode": MODE_AGENT,
    }


class ToolNodeSkillAllowlistTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        permission_manager.reset_session()
        # 节点用全局配置覆盖 metadata 里的同名键，只能从配置这一侧关掉确认卡。
        self._safety_enabled = app_config.agent_safety_confirmation_enabled
        app_config.agent_safety_confirmation_enabled = False

    def tearDown(self) -> None:
        app_config.agent_safety_confirmation_enabled = self._safety_enabled
        permission_manager.reset_session()

    async def _run_node(self, tool_name: str, args: dict, allowed: list[str]) -> dict:
        node = make_tool_node([_tool(tool_name)], skill_registry=_registry())

        async def _swallow(name, data, **_kwargs):  # noqa: ARG001
            """节点外没有 LangGraph 父 run，自定义事件无处可投。"""

        with patch.object(tool_node_module, "dispatch", _swallow):
            return await node(
                _state(tool_name, args, allowed),  # type: ignore[arg-type]
                {"metadata": {"thread_id": "t1"}},
            )

    async def test_plain_tool_batch_keeps_the_allowlist(self) -> None:
        update = await self._run_node("plugin_workspace", {"action": "get_context"}, ["plugin_workspace"])
        self.assertNotIn("skill_allowed_tools", update)

    async def test_loading_a_skill_unions_onto_the_existing_allowlist(self) -> None:
        update = await self._run_node(
            "skill",
            {"action": SKILL_ACTION_LOAD, "skill_name": "pptx", "action_name": "加载技能"},
            ["plugin_workspace"],
        )
        self.assertEqual(update["skill_allowed_tools"], ["office_pptx", "plugin_workspace"])


if __name__ == "__main__":
    unittest.main()
