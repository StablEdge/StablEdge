"""可写子代理构建拦截：构建类命令拒绝、轻量检查放行、主 Agent 与只读子代理不受影响。"""

from __future__ import annotations

import json
import unittest

from app.agent.services.subagent_build_guard import (
    SUBAGENT_BUILD_FORBIDDEN,
    build_command_hit,
    gate_subagent_build_calls,
)
from app.tools.delegate_constants import SUBAGENT_CAPABILITY_OPERABLE, SUBAGENT_CAPABILITY_READONLY

BLOCKED_COMMANDS = (
    "cargo build --release",
    "cd src-tauri; cargo check",
    "cargo clippy --all-targets -- -D warnings",
    "cargo test -p stabledge",
    "cargo +nightly build",
    "node scripts/run-cargo.mjs test",
    "node scripts/run-cargo.mjs clippy",
    "npm run build",
    "npm run tauri build",
    "npm run test:rust",
    "npm run check:all",
    "npm install",
    "npm ci",
    "pnpm add lodash",
    "npx vite build",
    "npx tauri dev",
    "node scripts/release.mjs",
    "node scripts/package-plugin.mjs foo",
    "pyinstaller main.spec",
)

ALLOWED_COMMANDS = (
    "python -m pytest -q app/agent",
    "python -m ruff check .",
    "npx vitest run src/features",
    "npm test",
    "npm run typecheck",
    "npm run lint",
    "npx tsc --noEmit",
    "node scripts/run-cargo.mjs fmt --check",
    "cargo fmt",
    "git status",
    "rg -n build_command docs",
)


def _call(command: str, call_id: str = "c1", *, field: str = "command") -> dict:
    return {"name": "terminal", "id": call_id, "args": {"action": "execute", field: command}}


class BuildCommandHitTests(unittest.TestCase):
    def test_build_commands_are_hit(self) -> None:
        for command in BLOCKED_COMMANDS:
            with self.subTest(command=command):
                self.assertIsNotNone(build_command_hit("terminal", {"command": command}))

    def test_lightweight_checks_pass(self) -> None:
        for command in ALLOWED_COMMANDS:
            with self.subTest(command=command):
                self.assertIsNone(build_command_hit("terminal", {"command": command}))

    def test_input_written_to_persistent_shell_is_checked(self) -> None:
        self.assertIsNotNone(build_command_hit("terminal", {"action": "write", "input": "cargo build\n"}))

    def test_other_tools_are_ignored(self) -> None:
        self.assertIsNone(build_command_hit("text_file", {"command": "cargo build"}))


class GateSubagentBuildCallsTests(unittest.TestCase):
    def test_operable_subagent_build_is_rejected_without_running(self) -> None:
        calls = [_call("cargo build", "b1"), _call("python -m pytest -q", "p1")]
        allowed, denied = gate_subagent_build_calls(calls, SUBAGENT_CAPABILITY_OPERABLE)
        self.assertEqual([c["id"] for c in allowed], ["p1"])
        self.assertEqual(len(denied), 1)
        message, result = denied[0]
        self.assertEqual(message.tool_call_id, "b1")
        error = json.loads(message.content)["error"]
        self.assertEqual(error["code"], SUBAGENT_BUILD_FORBIDDEN)
        self.assertIn("cargo build", error["message"])
        self.assertFalse(result["success"])

    def test_main_agent_is_not_affected(self) -> None:
        calls = [_call("cargo build")]
        allowed, denied = gate_subagent_build_calls(calls, "")
        self.assertEqual(allowed, calls)
        self.assertEqual(denied, [])

    def test_readonly_subagent_is_not_affected(self) -> None:
        # 只读子代理本来就没有 terminal；这里只确认拦截不误伤其他能力。
        calls = [_call("cargo build")]
        allowed, denied = gate_subagent_build_calls(calls, SUBAGENT_CAPABILITY_READONLY)
        self.assertEqual(allowed, calls)
        self.assertEqual(denied, [])


class ToolNodeBuildGateTests(unittest.IsolatedAsyncioTestCase):
    """走真实 tool_node：可写子代理的构建命令不执行，主 Agent 照常执行。"""

    async def _run_node(self, capability: str) -> tuple[list[str], dict]:
        from unittest.mock import patch

        from app.agent.nodes import tool_node as tool_node_module
        from app.agent.nodes.tool_node import make_tool_node
        from app.agent.services.tool_permissions import permission_manager
        from app.config import config as app_config
        from app.primitives.messages import AIMessage
        from app.primitives.tools import StructuredTool

        invoked: list[str] = []

        async def _terminal(action: str = "", command: str = "") -> str:  # noqa: ARG001
            invoked.append(command)
            return "ok"

        async def _swallow(name, data, **_kwargs):  # noqa: ARG001
            return None

        tool = StructuredTool.from_function(coroutine=_terminal, name="terminal", description="fake")
        state = {
            "messages": [AIMessage(content="", tool_calls=[_call("cargo build", "b1"), _call("git status", "g1")])],
            "tool_results": [],
            "skill_allowed_tools": [],
            "active_skills": [],
            "invoked_skills": {},
            "chat_mode": "agent",
        }
        permission_manager.reset_session()
        safety = app_config.agent_safety_confirmation_enabled
        app_config.agent_safety_confirmation_enabled = False
        try:
            node = make_tool_node([tool])
            with patch.object(tool_node_module, "dispatch", _swallow):
                update = await node(
                    state,  # type: ignore[arg-type]
                    {"metadata": {"thread_id": "t1", "subagent_capability": capability}},
                )
        finally:
            app_config.agent_safety_confirmation_enabled = safety
            permission_manager.reset_session()
        return invoked, update

    async def test_operable_subagent_build_not_executed(self) -> None:
        from app.primitives.messages import ToolMessage

        invoked, update = await self._run_node(SUBAGENT_CAPABILITY_OPERABLE)
        self.assertEqual(invoked, ["git status"])
        by_id = {m.tool_call_id: m for m in update["messages"] if isinstance(m, ToolMessage)}
        self.assertEqual(json.loads(by_id["b1"].content)["error"]["code"], SUBAGENT_BUILD_FORBIDDEN)

    async def test_main_agent_build_still_runs(self) -> None:
        invoked, _update = await self._run_node("")
        self.assertEqual(sorted(invoked), ["cargo build", "git status"])


if __name__ == "__main__":
    unittest.main()
