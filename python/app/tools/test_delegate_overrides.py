"""单项覆盖（方案 §5.1、§3.1）、模型档位（§2.6，5d）与 ``reply(hold=true)``（5e）。"""

from __future__ import annotations

import asyncio
import json
import time
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.model_slots import SLOT_AGENT
from app.agent.subagent_runtime import ask, registry
from app.agent.subagent_runtime import constants as sc
from app.agent.subagents import (
    SUBAGENT_BUILDER,
    SUBAGENT_QUICK,
    SUBAGENT_RESEARCHER,
    SubAgentRegistry,
    SubAgentSpec,
    create_default_registry,
)
from app.api.agent import cancel_state
from app.primitives.messages import AIMessage
from app.runtime.context import current_stream_id, current_thread_id
from app.tools import delegate_background as bg
from app.tools import delegate_dialog
from app.tools import delegate_overrides as ov
from app.tools.delegate import create_subagent_tool
from app.tools.delegate_constants import SUBAGENT_CAPABILITY_OPERABLE
from app.tools.test_delegate_dialog import THREAD, _live, _reset

STREAM = "stream-overrides"
ALL_TIERS = {
    "agent": "m/main",
    "subagent_fast": "m/fast",
    "subagent": "m/standard",
    "subagent_deep": "m/deep",
}


def _tool_names(tools) -> list[str]:
    return [tool.name for tool in tools]


class TierModelTests(unittest.TestCase):
    def test_fallback_chains(self) -> None:
        self.assertEqual(ov.tier_model(ALL_TIERS, sc.TIER_FAST), "m/fast")
        self.assertEqual(ov.tier_model(ALL_TIERS, sc.TIER_DEEP), "m/deep")
        no_fast = {k: v for k, v in ALL_TIERS.items() if k != "subagent_fast"}
        self.assertEqual(ov.tier_model(no_fast, sc.TIER_FAST), "m/standard")
        only_agent = {"agent": "m/main"}
        for tier in sc.TIERS:
            self.assertEqual(ov.tier_model(only_agent, tier), "m/main")
        # 深度档不回落标准档。
        self.assertEqual(ov.tier_model({"agent": "m/main", "subagent": "m/standard"}, sc.TIER_DEEP), "m/main")
        with self.assertRaises(ValueError):
            ov.tier_model({}, sc.TIER_STANDARD)
        self.assertEqual(ov.tier_model_or({}, sc.TIER_DEEP, "m/old"), "m/old")

    def test_preset_tiers_and_pinned_model(self) -> None:
        presets = create_default_registry([], [])
        self.assertEqual(presets.get(SUBAGENT_QUICK).tier, sc.TIER_FAST)
        self.assertEqual(presets.get(SUBAGENT_BUILDER).tier, sc.TIER_DEEP)
        self.assertEqual(presets.get(SUBAGENT_RESEARCHER).tier, sc.TIER_STANDARD)
        self.assertEqual(ov.spec_model(presets.get(SUBAGENT_QUICK), ALL_TIERS), "m/fast")
        pinned = SubAgentSpec(name="p", description="", model="m/pinned", tier=sc.TIER_DEEP)
        self.assertEqual(ov.spec_model(pinned, ALL_TIERS), "m/pinned")
        self.assertEqual(ov.effective_tier(pinned, False), "")

    def test_list_catalog(self) -> None:
        catalog = ov.preset_catalog(create_default_registry([], []), ALL_TIERS)
        self.assertEqual(catalog["tiers"], {"fast": "m/fast", "standard": "m/standard", "deep": "m/deep"})
        quick = next(p for p in catalog["presets"] if p["name"] == SUBAGENT_QUICK)
        self.assertEqual((quick["tier"], quick["model"], quick["deliver"]), ("fast", "m/fast", "inline"))


class OverrideRuleTests(unittest.TestCase):
    spec = SubAgentSpec(name="r", description="", steerable=True, dialog=True)

    def _apply(self, overrides: ov.RunOverrides, *, inherit: bool = False, unattended: bool = False):
        return ov.apply_overrides(self.spec, overrides, inherit_context=inherit, unattended=unattended)

    def _code(self, result) -> str:
        self.assertIsInstance(result, str)
        return json.loads(result)["error"]["code"]

    def test_each_override_applies_alone(self) -> None:
        self.assertIs(self._apply(ov.RunOverrides()), self.spec)
        changed = self._apply(ov.RunOverrides(deliver="document", steerable=False, dialog=False, tier="deep"))
        self.assertEqual(
            (changed.deliver, changed.steerable, changed.dialog, changed.interactive, changed.tier),
            ("document", False, False, False, "deep"),
        )
        self.assertTrue(self._apply(ov.RunOverrides(interactive=True)).interactive)

    def test_combination_rules(self) -> None:
        self.assertEqual(
            self._code(self._apply(ov.RunOverrides(tier="fast"), inherit=True)), sc.ERR_TIER_INHERIT_CONTEXT
        )
        self.assertEqual(
            self._code(self._apply(ov.RunOverrides(deliver="document"), inherit=True)), sc.ERR_DELIVER_INHERIT_CONTEXT
        )
        self.assertEqual(
            self._code(self._apply(ov.RunOverrides(dialog=True), inherit=True)), sc.ERR_INSTANCE_UNAVAILABLE
        )
        self.assertEqual(
            self._code(self._apply(ov.RunOverrides(interactive=True), unattended=True)), sc.ERR_INTERACTIVE_UNATTENDED
        )
        # 关掉的覆盖与带记忆不冲突。
        self.assertFalse(self._apply(ov.RunOverrides(dialog=False, deliver="inline"), inherit=True).dialog)
        self.assertEqual(
            self._code(ov.reject_outside_run(ov.RunOverrides(steerable=True), "list")), sc.ERR_OVERRIDE_RUN_ONLY
        )
        self.assertIsNone(ov.reject_outside_run(ov.RunOverrides(), "list"))

    def test_report_tool_follows_deliver(self) -> None:
        plain = [MagicMock()]
        plain[0].name = "text_file"
        with_report = ov.report_tools(plain, sc.DELIVER_DOCUMENT)
        self.assertEqual(_tool_names(with_report), ["text_file", sc.WRITE_REPORT_TOOL_NAME])
        self.assertIs(ov.report_tools(with_report, sc.DELIVER_DOCUMENT), with_report)
        self.assertEqual(_tool_names(ov.report_tools(with_report, sc.DELIVER_INLINE)), ["text_file"])
        self.assertIs(ov.report_tools(plain, sc.DELIVER_INLINE), plain)

    def test_fast_writer_note(self) -> None:
        writer = SubAgentSpec(name="w", description="", capability=SUBAGENT_CAPABILITY_OPERABLE)
        self.assertEqual(ov.tier_note(writer, ov.RunOverrides(tier="fast")), ov.FAST_WRITER_NOTE)
        self.assertEqual(ov.tier_note(writer, ov.RunOverrides(tier="deep")), "")
        self.assertEqual(ov.tier_note(self.spec, ov.RunOverrides(tier="fast")), "")


class ToolOverrideTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        _reset()
        self.registry = SubAgentRegistry()
        self.registry.register(SubAgentSpec(name="talker", description="", steerable=True, dialog=True))
        cancel_state._stream_cancel_events[STREAM] = asyncio.Event()
        self.tokens = (current_thread_id.set(THREAD), current_stream_id.set(STREAM))
        self.states: list[dict] = []
        self.spawned: list[dict] = []

    def tearDown(self) -> None:
        current_stream_id.reset(self.tokens[1])
        current_thread_id.reset(self.tokens[0])
        cancel_state._stream_cancel_events.pop(STREAM, None)
        _reset()

    async def _consume(self, _graph, initial_state, *_args, **_kwargs):
        self.states.append(initial_state)
        return {"messages": [*initial_state["messages"], AIMessage(content="结论")], "iteration": 1}

    async def _dispatch(self, name, payload, **_kwargs):
        if name == "worker_spawned":
            self.spawned.append(payload)

    def _config(self, worker_id: str, model_config: dict | None = None) -> dict:
        meta = {"tool_call_id": worker_id, "surface": "local", "model_config": model_config or ALL_TIERS}
        return {"metadata": meta}

    async def _invoke(self, args: dict, worker_id: str, model_config: dict | None = None):
        vision = AsyncMock(return_value=False)
        with (
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch("app.tools.delegate_run.consume_subagent_events", new=self._consume),
            patch("app.tools.delegate_run.dispatch", new=self._dispatch),
            patch("app.tools.delegate_run.record_subagent_run"),
            patch("app.tools.delegate_run._discard_browser_scope", new=AsyncMock()),
            patch("app.tools.delegate._resolve_subagent_vision", new=vision),
            patch("app.tools.delegate_dialog._resolve_subagent_vision", new=vision),
        ):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            result = await tool.ainvoke(args, config=self._config(worker_id, model_config))
            for job in list(bg._threads.get(THREAD, bg._ThreadJobs()).jobs.values()):
                if job.task is not None:
                    await job.task
            return result

    async def test_tier_override_picks_model_and_card_shows_tier(self) -> None:
        await self._invoke({"name": "talker", "task": "t", "wait": True, "tier": "deep"}, "w1")
        self.assertEqual(self.states[0]["model_config"][SLOT_AGENT], "m/deep")
        self.assertEqual(self.spawned[0]["tier"], "deep")
        # 续跑沿用首次档位，模型按当前设置刷新。
        changed = {**ALL_TIERS, "subagent_deep": "m/deep2"}
        await self._invoke({"action": "message", "worker_id": "w1", "message": "再看看"}, "w2", changed)
        self.assertEqual(self.states[1]["model_config"][SLOT_AGENT], "m/deep2")

    async def test_dialog_override_off_leaves_no_instance(self) -> None:
        text = await self._invoke({"name": "talker", "task": "t", "wait": True, "dialog": False}, "w1")
        self.assertEqual(text, "结论")
        self.assertFalse(self.spawned[0]["dialog"])
        self.assertIsNone(registry.find_idle(THREAD, "w1"))

    async def test_tier_with_inherit_context_and_override_outside_run(self) -> None:
        forked = json.loads(
            await self._invoke({"name": "talker", "task": "t", "inherit_context": True, "tier": "fast"}, "w1")
        )
        self.assertEqual(forked["error"]["code"], sc.ERR_TIER_INHERIT_CONTEXT)
        listed = json.loads(await self._invoke({"action": "list", "tier": "fast"}, "w2"))
        self.assertEqual(listed["error"]["code"], sc.ERR_OVERRIDE_RUN_ONLY)
        self.assertEqual(self.states, [])


class HoldTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        _reset()

    def tearDown(self) -> None:
        _reset()

    async def test_hold_extends_wait_until_cap_then_answer_arrives(self) -> None:
        run = _live()
        config = {"metadata": {"parent_thread_id": THREAD, "subagent_worker_id": "w1"}}
        with patch.object(ask, "ASK_MAIN_TIMEOUT_SECONDS", 0.05), patch.object(ask, "ASK_MAIN_HOLD_SECONDS", 30):
            task = asyncio.create_task(ask._ask_main("要问用户吗？", config=config))
            for _ in range(100):
                if run.question is not None:
                    break
                await asyncio.sleep(0)
            question_id = run.question.question_id
            held = json.loads(await delegate_dialog.reply(THREAD, "w1", "", question_id, hold=True))
            self.assertEqual(held["outcome"], sc.OUTCOME_HELD)
            self.assertIn("ask_user", held["next"])
            deadline = run.question.deadline
            self.assertAlmostEqual(deadline, run.question.asked_at + 30, delta=0.01)
            # 重复 hold 不再延长。
            ask.hold(THREAD, "w1", question_id)
            self.assertEqual(run.question.deadline, deadline)
            await asyncio.sleep(0.1)  # 超过原来的 0.05 秒，仍在等。
            self.assertFalse(task.done())
            self.assertEqual(await ask.reply(THREAD, "w1", "用户说保留", question_id), sc.OUTCOME_ANSWERED)
            self.assertEqual(await task, "主 Agent 回答：用户说保留")
        self.assertGreater(deadline, time.time())

    async def test_hold_errors(self) -> None:
        not_waiting = json.loads(await delegate_dialog.reply(THREAD, "w1", "", hold=True))
        self.assertEqual(not_waiting["error"]["code"], sc.ERR_NOT_WAITING)
        missing = json.loads(await delegate_dialog.reply(THREAD, " ", "", hold=True))
        self.assertEqual(missing["error"]["code"], sc.ERR_WORKER_REQUIRED)


if __name__ == "__main__":
    unittest.main()
