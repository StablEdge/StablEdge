"""间接执行守门：列表层不暴露、调用层再拒；判定只来自宿主（列表层问批量 exec-gates，调用层问逐条
exec-gate），问不到即拒。"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.nodes.tool_node import _run_one
from app.agent.services.mode_policy import MODE_AGENT
from app.agent.services.tool_permissions import permission_manager
from app.issues_gate import batch, client
from app.issues_gate.constants import (
    ACTION_PLUGIN_WORKER,
    ACTION_SCRIPT_PATH,
    ACTION_TASK_GRAPH,
    FIELD_ALLOWED,
    FIELD_CODE,
    FIELD_MESSAGE,
    ISSUE_INDIRECT_EXEC_DENIED,
    TASK_GRAPH_EXEC_TOOLS,
    TIMEOUT_DETAIL,
    UNREACHABLE_DETAIL,
)
from app.issues_gate.policy import action_for_call, filter_indirect_tools, indirect_exec_block
from app.issues_gate.testing import BatchGate
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id
from app.task_builder.constants import OP_GRAPH_RUN_TASK
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME, TOOL_SEARCH_TOOL_NAME
from app.tools.deferred_tools import make_deferred_meta_tools

THREAD = "thread-bound"
PLAIN_TOOL = "read"
SKILL_TOOL = "skill"
PLUGIN_WORKER_TOOL = "plugin_worker"
RUN_SCRIPT_INPUT = {"action": "run_script"}
PLUGIN_WORKSPACE_TOOL = "plugin_workspace"
INVOKE_ACTION_INPUT = {"action": "invoke_action", "event": "x"}
#: plugin_workspace 里不驱动插件执行的 action，受约束会话照常可用。
WORKSPACE_READ_ACTIONS = ("get_context", "list", "open", "capture_view", "attach_file", "worker_errors")
TERMINAL_TOOL = "terminal"
SCRIPT_INPUT = {"action": "execute", "script_path": "scripts/job.py", "action_name": "x"}
COMMAND_INPUT = {"action": "execute", "command": "python scripts/job.py", "action_name": "x"}
DENIED_TEXT = f"{ISSUE_INDIRECT_EXEC_DENIED}: 会话受 issue 约束（task_graph）"


def _tool(name: str, invoked: list[str] | None = None) -> StructuredTool:
    async def _run(**kwargs) -> str:  # noqa: ARG001
        if invoked is not None:
            invoked.append(name)
        return "ok"

    return StructuredTool.from_function(coroutine=_run, name=name, description=f"fake {name}")


class _Gate:
    """假宿主：记录每次询问，按 ``reply`` 回包；``reply`` 为异常时抛出。"""

    def __init__(self, reply: object) -> None:
        self.reply = reply
        self.calls: list[tuple[str, str]] = []

    async def __call__(self, thread_id: str, action: str) -> object:
        self.calls.append((thread_id, action))
        if isinstance(self.reply, BaseException):
            raise self.reply
        return self.reply


DENY = {FIELD_ALLOWED: False, FIELD_CODE: ISSUE_INDIRECT_EXEC_DENIED, FIELD_MESSAGE: DENIED_TEXT}
ALLOW = {FIELD_ALLOWED: True}


class IssuesGateTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        permission_manager.reset_session()
        self._token = current_thread_id.set(THREAD)

    def tearDown(self) -> None:
        current_thread_id.reset(self._token)
        permission_manager.reset_session()

    def _patch(self, reply: object) -> _Gate:
        """逐条（调用层）与批量（列表层）都按同一个 ``reply`` 回；批量的记录在 ``self.batch_gate``。"""
        gate = _Gate(reply)
        self.batch_gate = BatchGate(reply)
        for patcher in (patch.object(client, "_post", gate), patch.object(batch, "_post_batch", self.batch_gate)):
            patcher.start()
            self.addCleanup(patcher.stop)
        return gate

    def _catalog(self) -> list[StructuredTool]:
        names = [PLAIN_TOOL, SKILL_TOOL, PLUGIN_WORKSPACE_TOOL, PLUGIN_WORKER_TOOL, *sorted(TASK_GRAPH_EXEC_TOOLS)]
        return [_tool(name) for name in names]

    def test_action_classification(self) -> None:
        self.assertEqual(action_for_call(OP_GRAPH_RUN_TASK, {}), ACTION_TASK_GRAPH)
        self.assertEqual(action_for_call(PLUGIN_WORKER_TOOL, {}), ACTION_PLUGIN_WORKER)
        self.assertEqual(action_for_call(PLUGIN_WORKSPACE_TOOL, INVOKE_ACTION_INPUT), ACTION_PLUGIN_WORKER)
        for action in WORKSPACE_READ_ACTIONS:
            self.assertIsNone(action_for_call(PLUGIN_WORKSPACE_TOOL, {"action": action}))
        self.assertIsNone(action_for_call(SKILL_TOOL, RUN_SCRIPT_INPUT))
        self.assertIsNone(action_for_call(PLAIN_TOOL, {}))
        # 经 call_deferred_tool 延迟调用时按真实工具判，不能靠包一层绕过。
        deferred = {"name": PLUGIN_WORKSPACE_TOOL, "arguments": INVOKE_ACTION_INPUT}
        self.assertEqual(action_for_call(CALL_DEFERRED_TOOL_NAME, deferred), ACTION_PLUGIN_WORKER)
        worker = {"name": PLUGIN_WORKER_TOOL, "arguments": {}}
        self.assertEqual(action_for_call(CALL_DEFERRED_TOOL_NAME, worker), ACTION_PLUGIN_WORKER)

    async def test_constrained_session_hides_exec_tools(self) -> None:
        gate = self._patch(DENY)
        names = [t.name for t in await filter_indirect_tools(self._catalog())]
        # plugin_workspace 只拦 invoke_action，工具本身留在列表里。
        self.assertEqual(names, [PLAIN_TOOL, SKILL_TOOL, PLUGIN_WORKSPACE_TOOL])
        # 整份列表只问一次批量（Q-49），出现的类别去重排序，带的是当前会话；不再逐条问。
        self.assertEqual(self.batch_gate.calls, [(THREAD, (ACTION_PLUGIN_WORKER, ACTION_TASK_GRAPH))])
        self.assertEqual(gate.calls, [])

    async def test_unconstrained_session_keeps_everything(self) -> None:
        self._patch(ALLOW)
        catalog = self._catalog()
        self.assertEqual(await filter_indirect_tools(catalog), catalog)
        self.assertIsNone(await indirect_exec_block(OP_GRAPH_RUN_TASK, {}))

    async def test_gate_failure_fails_closed(self) -> None:
        # 判定超时与连不上文案分开（Q-49），都拒。
        cases = (
            (TimeoutError("slow"), TIMEOUT_DETAIL),
            (RuntimeError("HTTP 500"), UNREACHABLE_DETAIL),
            (["junk"], UNREACHABLE_DETAIL),
            ({FIELD_CODE: "x"}, UNREACHABLE_DETAIL),
        )
        for reply, detail in cases:
            with self.subTest(reply=reply):
                self._patch(reply)
                names = [t.name for t in await filter_indirect_tools(self._catalog())]
                self.assertEqual(names, [PLAIN_TOOL, SKILL_TOOL, PLUGIN_WORKSPACE_TOOL])
                for name, args in ((OP_GRAPH_RUN_TASK, {}), (PLUGIN_WORKER_TOOL, {})):
                    block = await indirect_exec_block(name, args)
                    self.assertIsNotNone(block)
                    self.assertTrue(block.startswith(ISSUE_INDIRECT_EXEC_DENIED))
                    self.assertIn(detail, block)

    async def test_every_call_asks_host_again(self) -> None:
        # sidecar 不跨轮缓存：issue 约束随时可能挂上或解除，每次列表构建、每次调用都问宿主。
        self._patch(ALLOW)
        check = AsyncMock(return_value=None)
        with patch.object(client, "check", check):
            catalog = self._catalog()
            await filter_indirect_tools(catalog)
            await filter_indirect_tools(catalog)
            # 每次构建问一次批量，列表层不逐条问。
            self.assertEqual(len(self.batch_gate.calls), 2)
            self.assertEqual(check.await_count, 0)
            await indirect_exec_block(OP_GRAPH_RUN_TASK, {})
            await indirect_exec_block(OP_GRAPH_RUN_TASK, {})
            self.assertEqual(check.await_count, 2)

    async def test_missing_thread_is_unconstrained_without_asking(self) -> None:
        gate = self._patch(DENY)
        current_thread_id.set(None)
        catalog = self._catalog()
        self.assertEqual(await filter_indirect_tools(catalog), catalog)
        self.assertIsNone(await indirect_exec_block(OP_GRAPH_RUN_TASK, {}))
        self.assertEqual(gate.calls, [])
        self.assertEqual(self.batch_gate.calls, [])

    async def test_denial_without_message_uses_code(self) -> None:
        self._patch({FIELD_ALLOWED: False, FIELD_CODE: ISSUE_INDIRECT_EXEC_DENIED})
        block = await indirect_exec_block(OP_GRAPH_RUN_TASK, {})
        self.assertTrue(block.startswith(f"{ISSUE_INDIRECT_EXEC_DENIED}: "))

    async def test_tool_search_hides_exec_tools(self) -> None:
        self._patch(DENY)
        search = next(t for t in make_deferred_meta_tools(self._catalog()) if t.name == TOOL_SEARCH_TOOL_NAME)
        query = f"select:{OP_GRAPH_RUN_TASK},{PLUGIN_WORKER_TOOL},{SKILL_TOOL},{PLAIN_TOOL}"
        output = await search.ainvoke({"query": query}, config={"metadata": {"chat_mode": MODE_AGENT}})
        self.assertIn(PLAIN_TOOL, output)
        self.assertIn(SKILL_TOOL, output)
        self.assertNotIn(f'"{PLUGIN_WORKER_TOOL}"', output)
        self.assertNotIn(OP_GRAPH_RUN_TASK, output)

    async def _drive(self, tool_name: str, args: dict, extra: dict | None = None) -> tuple[list[str], dict]:
        invoked: list[str] = []
        tool_call = {"name": tool_name, "id": "c1", "args": args}
        metadata = {"chat_mode": MODE_AGENT, "thread_id": THREAD, **(extra or {})}
        _msg, result = await _run_one(
            tool_call, {tool_name: _tool(tool_name, invoked)}, asyncio.Semaphore(1), {"metadata": metadata}
        )
        return invoked, result

    async def test_run_one_rejects_without_executing(self) -> None:
        self._patch(DENY)
        # 任务图工具只在 Task Builder 会话里可用，这里验证它在那里仍被 issues gate 拦下。
        invoked, result = await self._drive(OP_GRAPH_RUN_TASK, {}, {"task_builder": True})
        self.assertEqual(invoked, [])
        self.assertFalse(result["success"])
        self.assertIn(ISSUE_INDIRECT_EXEC_DENIED, result["output"])

    async def test_skill_run_script_still_bypasses_call_gate(self) -> None:
        # skill run_script 经 0.4.6 评估不拦（只做联网白名单硬化）。
        gate = self._patch(DENY)
        self.assertIsNone(await indirect_exec_block(SKILL_TOOL, RUN_SCRIPT_INPUT))
        self.assertEqual(gate.calls, [])

    async def test_constrained_session_rejects_plugin_worker_and_invoke_action(self) -> None:
        gate = self._patch(DENY)
        for name, args in ((PLUGIN_WORKER_TOOL, {}), (PLUGIN_WORKSPACE_TOOL, INVOKE_ACTION_INPUT)):
            with self.subTest(tool=name):
                invoked, result = await self._drive(name, args)
                self.assertEqual(invoked, [])
                self.assertFalse(result["success"])
                self.assertIn(ISSUE_INDIRECT_EXEC_DENIED, result["output"])
        self.assertEqual(gate.calls, [(THREAD, ACTION_PLUGIN_WORKER)] * 2)

    async def test_workspace_read_actions_are_not_asked(self) -> None:
        gate = self._patch(DENY)
        for action in WORKSPACE_READ_ACTIONS:
            self.assertIsNone(await indirect_exec_block(PLUGIN_WORKSPACE_TOOL, {"action": action}))
        self.assertEqual(gate.calls, [])

    def test_script_path_classification(self) -> None:
        self.assertEqual(action_for_call(TERMINAL_TOOL, SCRIPT_INPUT), ACTION_SCRIPT_PATH)
        self.assertEqual(action_for_call("shell_execute", {"script_path": "a.py"}), ACTION_SCRIPT_PATH)
        deferred = {"name": TERMINAL_TOOL, "arguments": SCRIPT_INPUT}
        self.assertEqual(action_for_call(CALL_DEFERRED_TOOL_NAME, deferred), ACTION_SCRIPT_PATH)
        for args in (COMMAND_INPUT, {**COMMAND_INPUT, "script_path": "  "}, {"action": "write", "script_path": "a.py"}):
            self.assertIsNone(action_for_call(TERMINAL_TOOL, args))

    async def test_constrained_session_rejects_script_path_but_not_command(self) -> None:
        gate = self._patch(DENY)
        invoked, result = await self._drive(TERMINAL_TOOL, SCRIPT_INPUT)
        self.assertEqual(invoked, [])
        self.assertFalse(result["success"])
        self.assertIn(ISSUE_INDIRECT_EXEC_DENIED, result["output"])
        self.assertEqual(gate.calls, [(THREAD, ACTION_SCRIPT_PATH)])
        # 普通 command 不问 exec-gate，继续由宿主 guard_shell 分档。
        self.assertIsNone(await indirect_exec_block(TERMINAL_TOOL, COMMAND_INPUT))
        self.assertEqual(len(gate.calls), 1)
        # terminal 工具本身留在列表里。
        names = [t.name for t in await filter_indirect_tools([_tool(TERMINAL_TOOL)])]
        self.assertEqual(names, [TERMINAL_TOOL])

    async def test_unconstrained_session_keeps_script_path(self) -> None:
        self._patch(ALLOW)
        self.assertIsNone(await indirect_exec_block(TERMINAL_TOOL, SCRIPT_INPUT))

    async def test_unconstrained_session_keeps_plugin_worker(self) -> None:
        self._patch(ALLOW)
        for name, args in ((PLUGIN_WORKER_TOOL, {}), (PLUGIN_WORKSPACE_TOOL, INVOKE_ACTION_INPUT)):
            with self.subTest(tool=name):
                self.assertIsNone(await indirect_exec_block(name, args))

    async def test_run_one_unrelated_tool_not_asked(self) -> None:
        gate = self._patch(DENY)
        invoked, result = await self._drive(PLAIN_TOOL, {})
        self.assertEqual(invoked, [PLAIN_TOOL])
        self.assertTrue(result["success"])
        self.assertEqual(gate.calls, [])


FULL_THREAD = "thread-9f3c2a7d-full-identifier"


@pytest.mark.parametrize(
    "reply",
    [TimeoutError(f"timeout for {FULL_THREAD}"), RuntimeError(f"HTTP 500 {FULL_THREAD}"), ["junk"], {FIELD_CODE: "x"}],
    ids=["timeout", "error", "not-dict", "no-allowed"],
)
def test_gate_failure_logs_warning_without_thread(reply: object, caplog: pytest.LogCaptureFixture) -> None:
    gate = _Gate(reply)
    with patch.object(client, "_post", gate), caplog.at_level("WARNING", logger=client.logger.name):
        verdict = asyncio.run(client.check(FULL_THREAD, ACTION_TASK_GRAPH))
    assert verdict is not None
    # 读超时重试 1 次（Q-49），其余失败不重试。
    expected_calls = 2 if isinstance(reply, TimeoutError) else 1
    assert gate.calls == [(FULL_THREAD, ACTION_TASK_GRAPH)] * expected_calls
    warnings = [r for r in caplog.records if r.name == client.logger.name and r.levelname == "WARNING"]
    assert len(warnings) == 1
    text = warnings[0].getMessage()
    assert ISSUE_INDIRECT_EXEC_DENIED in text
    assert ACTION_TASK_GRAPH in text
    assert FULL_THREAD not in caplog.text


if __name__ == "__main__":
    unittest.main()
