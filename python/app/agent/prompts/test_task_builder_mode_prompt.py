"""Task Builder prompt 管线回归：独立身份与结构化上下文注入。"""

from __future__ import annotations

import unittest

from app.agent.prompts import PromptBuilder
from app.agent.prompts.core import ROLE_PROMPT, SUBAGENT_GUIDE
from app.agent.prompts.modes.subagent_mode import SUBAGENT_ROLE_PROMPT
from app.agent.prompts.modes.task_builder_mode import (
    TASK_BUILDER_MULTI_TASK_PROMPT,
    TASK_BUILDER_ROLE_PROMPT,
)
from app.primitives.tools import StructuredTool

_STATE = {
    "long_term_memory": "",
    "chat_mode": "agent",
    "harness": True,
    "task_builder": True,
    "task_builder_context": {
        "task_id": "task-1",
        "node_schemas": [{"type": "start"}, {"type": "end"}],
        "graph": {"nodes": [], "edges": []},
    },
}


def _tool(name: str) -> StructuredTool:
    async def _noop() -> str:
        return "ok"

    return StructuredTool.from_function(coroutine=_noop, name=name, description="fake")


class TaskBuilderPromptTests(unittest.IsolatedAsyncioTestCase):
    async def test_builder_beats_regular_mode_resolution(self) -> None:
        text = await PromptBuilder().build(_STATE, [_tool("graph_snapshot")])
        self.assertIn(TASK_BUILDER_ROLE_PROMPT, text)
        self.assertNotIn(ROLE_PROMPT, text)
        self.assertNotIn(SUBAGENT_ROLE_PROMPT, text)

    async def test_builder_receives_graph_context(self) -> None:
        text = await PromptBuilder().build(_STATE, [_tool("graph_snapshot")])
        self.assertIn('"task_id":"task-1"', text)
        self.assertIn('"type":"start"', text)

    async def test_builder_does_not_receive_subagent_guide(self) -> None:
        text = await PromptBuilder().build(_STATE, [_tool("graph_snapshot")])
        self.assertNotIn(SUBAGENT_GUIDE, text)

    async def test_multi_task_section_only_for_chat_surface(self) -> None:
        canvas = await PromptBuilder().build(_STATE, [_tool("graph_snapshot")])
        self.assertNotIn(TASK_BUILDER_MULTI_TASK_PROMPT, canvas)
        chat_state = {
            **_STATE,
            "task_builder_context": {**_STATE["task_builder_context"], "multi_task": True},
        }
        chat = await PromptBuilder().build(chat_state, [_tool("graph_snapshot")])
        self.assertIn(TASK_BUILDER_MULTI_TASK_PROMPT, chat)


if __name__ == "__main__":
    unittest.main()
