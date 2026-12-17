"""B3：一张 MCP 卡的放行生效后，同对话同服务器还在等的卡被唤醒复查。

- 管理器层：``nudge`` 只唤醒、不替用户作答；复查放行按批准落定，复查不放行同一张卡接着等；
- 适配器层：两次并发调用都要审批，只答第一张「始终允许此工具」，第二张不带审批再问宿主一次，
  宿主放行就直接用这次结果并发 ``mcp_approval_released``；宿主仍要审批时不另弹新卡；
  「仅本次」不唤醒任何卡。

宿主用假网关（``McpGateway(post=...)``）替身，不连真实安全网关。
"""

from __future__ import annotations

import asyncio
import unittest
from typing import Any
from unittest.mock import patch

from app.agent.eventbus.names import CUSTOM_EVENT_MCP_APPROVAL_RELEASED
from app.agent.services import mcp_adapter, tool_permissions
from app.agent.services.ability_visibility import CHAT_MODE_METADATA_KEY
from app.agent.services.mode_policy import MODE_AGENT
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.mcp.constants import (
    CALL_APPROVAL_KEY,
    DECISION_ALWAYS_TOOL,
    DECISION_ONCE,
    EDIT_KEY_DECISION,
    ROUTE_MCP_CALL,
)
from app.mcp.gateway import McpGateway

MCP_NAME = "mcp__fs__read_file"
#: 按状态同步时最多让事件循环转的次数（只是防死循环的上限，正常几十次内就到）。
_MAX_LOOP_TURNS = 1000
_OK = {
    "status": "ok",
    "content": [{"type": "text", "text": "file body"}],
    "structured": None,
    "is_error": False,
    "truncated": False,
}
_APPROVAL = {
    "status": "approval_required",
    "approval_id": "host-a",
    "server": "fs",
    "scope": "user",
    "tool": "read_file",
    "annotations": {"read_only": False},
    "choices": ["once", "thread", "always_tool", "always_server", "deny"],
}


class _Host:
    """假宿主：带审批的重试一律放行；不带审批的调用在「规则已写」后放行，否则要审批。"""

    def __init__(self, covers_after_rule: bool = True) -> None:
        self.covers_after_rule = covers_after_rule
        self.rule_written = False
        self.calls: list[dict[str, Any]] = []
        self.on_recheck: list[Any] = []

    async def __call__(self, route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG002
        if route != ROUTE_MCP_CALL:
            return {}
        self.calls.append(payload)
        approval = payload.get(CALL_APPROVAL_KEY)
        if approval:
            self.rule_written = self.rule_written or approval["decision"] == DECISION_ALWAYS_TOOL
            return dict(_OK)
        seen = [call for call in self.calls if call["call_id"] == payload["call_id"]]
        if len(seen) > 1:
            for hook in self.on_recheck:
                asyncio.get_running_loop().call_soon(hook, payload["call_id"])
        if self.rule_written and self.covers_after_rule:
            return dict(_OK)
        return dict(_APPROVAL)


class _Case(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []
        self.cards: list[dict[str, Any]] = []

        async def _capture(name: str, payload: dict[str, Any], config: Any) -> None:  # noqa: ARG001
            self.events.append((name, payload))

        for target, name, value in (
            (mcp_adapter, "emit_custom_event", _capture),
            (tool_permissions, "dispatch", self._dispatch),
        ):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(mcp_adapter.set_gateway_for_tests, None)
        permission_manager.reset_session()

    async def _dispatch(self, name: str, event: dict[str, Any], **_kwargs) -> None:  # noqa: ARG002
        self.cards.append(event)
        if len(self.cards) == 2:  # 两张卡都在等了，才答第一张
            first = next(card for card in self.cards if card["tool_input"]["path"] == "a")
            asyncio.get_running_loop().call_soon(self.answer, first["approval_id"], self.first_decision)

    first_decision = DECISION_ALWAYS_TOOL

    @staticmethod
    def answer(approval_id: str, decision: str) -> None:
        permission_manager.submit_approval_with_tool(
            approval_id, True, tool_name=MCP_NAME, edits={EDIT_KEY_DECISION: decision}
        )

    def use_host(self, host: _Host) -> _Host:
        mcp_adapter.set_gateway_for_tests(McpGateway(post=host))
        return host

    async def call(self, call_id: str, path: str) -> str:
        metadata = {"thread_id": "t1", "tool_call_id": call_id, CHAT_MODE_METADATA_KEY: MODE_AGENT}
        return await mcp_adapter.call_mcp(MCP_NAME, {"path": path}, metadata, {"metadata": metadata})

    def released(self) -> list[dict[str, Any]]:
        return [payload for name, payload in self.events if name == CUSTOM_EVENT_MCP_APPROVAL_RELEASED]


class ManagerNudgeTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        patcher = patch.object(tool_permissions, "dispatch", self._noop)
        patcher.start()
        self.addCleanup(patcher.stop)
        permission_manager.reset_session()

    @staticmethod
    async def _noop(*_args: Any, **_kwargs: Any) -> None:
        return None

    async def wait(self, approval_id: str, recheck: Any) -> ApprovalOutcome:
        return await permission_manager.request_approval_outcome(
            approval_id=approval_id,
            tool_name=MCP_NAME,
            tool_input={},
            config={"metadata": {}},
            timeout_seconds=30,
            allow_session_wide=False,
            recheck=recheck,
        )

    async def test_nudge_with_passing_recheck_settles_as_approved(self) -> None:
        task = asyncio.create_task(self.wait("t1:x:c2", self._returns(True)))
        await asyncio.sleep(0)
        self.assertTrue(permission_manager.nudge("t1:x:c2"))
        self.assertIs(await task, ApprovalOutcome.APPROVED)
        self.assertEqual(permission_manager.pending_count("t1"), 0)

    async def test_failing_recheck_keeps_the_same_card_waiting_for_the_user(self) -> None:
        calls: list[int] = []
        task = asyncio.create_task(self.wait("t1:x:c2", self._returns(False, calls)))
        await asyncio.sleep(0)
        self.assertTrue(permission_manager.nudge("t1:x:c2"))
        await self.back_to_waiting("t1:x:c2")
        self.assertFalse(task.done())
        self.assertEqual((calls, permission_manager.pending_count("t1")), ([1], 1))
        permission_manager.submit_approval("t1:x:c2", False)
        self.assertIs(await task, ApprovalOutcome.REJECTED)

    async def test_nudge_without_recheck_never_counts_as_an_answer(self) -> None:
        task = asyncio.create_task(self.wait("t1:x:c2", None))
        await asyncio.sleep(0)
        self.assertTrue(permission_manager.nudge("t1:x:c2"))
        await self.back_to_waiting("t1:x:c2")
        self.assertFalse(task.done())
        permission_manager.submit_approval("t1:x:c2", True)
        self.assertIs(await task, ApprovalOutcome.APPROVED)

    async def test_nudge_of_unknown_or_answered_card_is_a_no_op(self) -> None:
        self.assertFalse(permission_manager.nudge("t1:x:none"))
        task = asyncio.create_task(self.wait("t1:x:c2", self._returns(True)))
        await asyncio.sleep(0)
        permission_manager.submit_approval("t1:x:c2", False)
        self.assertFalse(permission_manager.nudge("t1:x:c2"))
        self.assertIs(await task, ApprovalOutcome.REJECTED)

    @staticmethod
    async def back_to_waiting(approval_id: str) -> None:
        """等到被唤醒的卡处理完这次唤醒、重新进入等待（``nudged`` 已消费且事件已清）。

        按状态同步，不按墙钟等：Windows 上 asyncio 的时钟粒度约 15.6ms，``sleep(0.01)``
        往往只轮一次事件循环，卡还没走到复查。
        """
        pending = permission_manager._pending[approval_id]
        for _ in range(_MAX_LOOP_TURNS):
            if not pending.nudged and not pending.event.is_set():
                return
            await asyncio.sleep(0)
        raise AssertionError(f"{approval_id} 没有回到等待")

    @staticmethod
    def _returns(value: bool, calls: list[int] | None = None) -> Any:
        async def _recheck() -> bool:
            if calls is not None:
                calls.append(1)
            return value

        return _recheck


class AdapterReleaseTests(_Case):
    async def test_always_allow_releases_the_other_waiting_card(self) -> None:
        host = self.use_host(_Host())
        first, second = await asyncio.gather(self.call("c1", "a"), self.call("c2", "b"))
        self.assertIn("file body", first)
        self.assertIn("file body", second)
        self.assertEqual(len(self.cards), 2)
        second_card = next(card for card in self.cards if card["tool_input"]["path"] == "b")
        [released] = self.released()
        self.assertEqual(released["approval_id"], second_card["approval_id"])
        self.assertEqual((released["tool_call_id"], released["server"]), ("c2", "fs"))
        c2_calls = [call for call in host.calls if call["call_id"] == "c2"]
        self.assertEqual(len(c2_calls), 2)
        self.assertNotIn(CALL_APPROVAL_KEY, c2_calls[1])
        self.assertNotEqual(c2_calls[0]["request_id"], c2_calls[1]["request_id"])

    async def test_host_still_asking_keeps_the_same_card_and_no_new_one(self) -> None:
        host = self.use_host(_Host(covers_after_rule=False))
        second_id: list[str] = []

        def _answer_second(call_id: str) -> None:
            if call_id == "c2":
                second_id.append(next(c["approval_id"] for c in self.cards if c["tool_input"]["path"] == "b"))
                self.answer(second_id[0], DECISION_ONCE)

        host.on_recheck.append(_answer_second)
        first, second = await asyncio.gather(self.call("c1", "a"), self.call("c2", "b"))
        self.assertIn("file body", first)
        self.assertIn("file body", second)
        self.assertEqual(len(self.cards), 2)
        self.assertEqual(self.released(), [])
        c2_calls = [call for call in host.calls if call["call_id"] == "c2"]
        self.assertEqual([CALL_APPROVAL_KEY in call for call in c2_calls], [False, False, True])
        self.assertEqual(c2_calls[2][CALL_APPROVAL_KEY]["decision"], DECISION_ONCE)

    async def test_allow_once_does_not_wake_other_cards(self) -> None:
        self.first_decision = DECISION_ONCE
        host = self.use_host(_Host())
        first = asyncio.create_task(self.call("c1", "a"))
        second = asyncio.create_task(self.call("c2", "b"))
        self.assertIn("file body", await first)
        # 唤醒（若有）发生在第一张卡的调用返回之前；此刻第二张卡必须仍是未被唤醒的等待态。
        second_id = next(c["approval_id"] for c in self.cards if c["tool_input"]["path"] == "b")
        pending = permission_manager._pending[second_id]
        self.assertEqual((pending.nudged, pending.event.is_set()), (False, False))
        self.answer(second_id, DECISION_ONCE)
        self.assertIn("file body", await second)
        self.assertEqual(self.released(), [])
        c2_calls = [call for call in host.calls if call["call_id"] == "c2"]
        self.assertEqual([CALL_APPROVAL_KEY in call for call in c2_calls], [False, True])


if __name__ == "__main__":
    unittest.main()
