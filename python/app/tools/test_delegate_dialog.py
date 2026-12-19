"""子代理对话：运行中插话、ask_main / reply、交付后追问与用户续聊（方案 §2.2、§2.3、§2.5）。"""

from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.nodes.background_inbox import QUESTION_HEADER, format_background_results
from app.agent.prompts.definition_keys import FROM_MAIN, FROM_USER
from app.agent.subagent_runtime import ask, inbox, registry, user_dialog
from app.agent.subagent_runtime import constants as sc
from app.agent.subagent_runtime.registry import LiveRun
from app.agent.subagents import SubAgentRegistry, SubAgentSpec
from app.api.agent import cancel_state
from app.primitives.messages import AIMessage, HumanMessage
from app.runtime.context import current_stream_id, current_thread_id
from app.tools import delegate_background as bg
from app.tools import delegate_dialog
from app.tools.delegate import create_subagent_tool

THREAD = "thread-dialog"
STREAM = "stream-dialog"
MODEL_CONFIG = {"agent": "openai/main", "subagent": "anthropic/sub"}


def _config(worker_id: str) -> dict:
    return {"metadata": {"tool_call_id": worker_id, "surface": "local", "model_config": MODEL_CONFIG}}


def _reset() -> None:
    bg.reset_for_tests()
    registry.reset_for_tests()
    user_dialog.reset_for_tests()


def _live(worker_id: str = "w1", *, steerable: bool = True, dialog: bool = True) -> LiveRun:
    run = LiveRun(THREAD, worker_id, f"subagent-{worker_id}", "researcher", "调研", steerable, dialog, AsyncMock())
    registry.open_run(run)
    return run


class InboxTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        _reset()

    def tearDown(self) -> None:
        _reset()

    async def test_steer_is_queued_announced_and_appended_after_tool_results(self) -> None:
        run = _live()
        self.assertEqual(await inbox.post_steer(THREAD, "w1", "只看 Rust 部分", FROM_USER), sc.OUTCOME_DELIVERED)
        run.emit_state.assert_awaited_once()
        self.assertEqual(run.emit_state.await_args.args[1]["steer"]["source"], FROM_USER)
        update: dict = {"messages": ["tool-result"]}
        inbox.append_steer_messages({"subagent_worker_id": "w1", "parent_thread_id": THREAD}, update)
        self.assertEqual(update["messages"][0], "tool-result")
        self.assertIsInstance(update["messages"][1], HumanMessage)
        self.assertIn("只看 Rust 部分", update["messages"][1].content)
        self.assertEqual(run.steers, [])

    async def test_steer_resolves_instance_thread(self) -> None:
        _live()
        self.assertEqual(await inbox.post_steer(THREAD, "subagent-w1", "补充", FROM_MAIN), sc.OUTCOME_DELIVERED)

    async def test_steer_errors(self) -> None:
        self.assertEqual(await inbox.post_steer(THREAD, "missing", "x", FROM_MAIN), sc.ERR_NOT_RUNNING)
        _live("w2", steerable=False)
        self.assertEqual(await inbox.post_steer(THREAD, "w2", "x", FROM_MAIN), sc.ERR_NOT_STEERABLE)

    async def test_steer_identity_comes_from_run_config_metadata(self) -> None:
        # 运行时 AgentState 不带子代理身份键，身份只在 delegate 写的 config metadata 里。
        run = _live()
        await inbox.post_steer(THREAD, "w1", "改看前端", FROM_MAIN)
        update: dict = {"messages": ["tool-result"]}
        config = {"metadata": {"subagent_worker_id": "w1", "parent_thread_id": THREAD}}
        inbox.append_steer_messages({}, update, config)
        self.assertEqual(len(update["messages"]), 2)
        self.assertIn("改看前端", update["messages"][1].content)
        self.assertEqual(run.steers, [])

    async def test_main_graph_state_is_noop(self) -> None:
        update: dict = {"messages": ["r"]}
        inbox.append_steer_messages({}, update)
        self.assertEqual(update, {"messages": ["r"]})

    async def test_message_validation_and_leftover_note(self) -> None:
        self.assertEqual(
            json.loads(await delegate_dialog.steer(THREAD, "w1", " "))["error"]["code"], sc.ERR_MESSAGE_REQUIRED
        )
        too_long = "x" * (sc.SUBAGENT_MESSAGE_MAX_CHARS + 1)
        self.assertEqual(
            json.loads(await delegate_dialog.steer(THREAD, "w1", too_long))["error"]["code"], sc.ERR_MESSAGE_TOO_LONG
        )
        self.assertEqual(
            json.loads(await delegate_dialog.steer(THREAD, "", "x"))["error"]["code"], sc.ERR_WORKER_REQUIRED
        )
        self.assertEqual(inbox.leftover_note([]), "")
        self.assertIn("晚到", inbox.leftover_note([registry.Steer("晚到", FROM_MAIN)]))


class AskMainTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        _reset()

    def tearDown(self) -> None:
        _reset()

    def _config(self, worker_id: str = "w1") -> dict:
        return {"metadata": {"parent_thread_id": THREAD, "subagent_worker_id": worker_id}}

    async def _wait_question(self, run: LiveRun) -> None:
        for _ in range(100):
            if run.question is not None:
                return
            await asyncio.sleep(0)
        self.fail("ask_main did not post a question")

    async def test_question_is_delivered_then_answered(self) -> None:
        run = _live()
        task = asyncio.create_task(ask._ask_main("保留旧接口吗？", ["保留", "替换"], config=self._config()))
        await self._wait_question(run)
        self.assertEqual(run.phase, sc.PHASE_WAITING)
        pending = bg.take_finished(THREAD)
        self.assertEqual(pending[0]["kind"], bg.KIND_QUESTION)
        self.assertIn("A. 保留", pending[0]["answer"])
        self.assertIn(QUESTION_HEADER, format_background_results(pending))
        self.assertEqual(await ask.reply(THREAD, "w1", "保留"), sc.OUTCOME_ANSWERED)
        self.assertEqual(await task, "主 Agent 回答：保留")
        self.assertEqual(run.phase, sc.PHASE_RUNNING)

    async def test_timeout_withdraws_question_and_late_answer_becomes_steer(self) -> None:
        run = _live()
        with patch.object(ask, "ASK_MAIN_TIMEOUT_SECONDS", 0.01):
            self.assertEqual(await ask._ask_main("要不要改？", config=self._config()), ask.ASSUME_TEXT)
        self.assertFalse(bg.has_undelivered(THREAD))
        self.assertEqual(await ask.reply(THREAD, "w1", "要改"), sc.OUTCOME_ANSWER_AS_STEER)
        self.assertTrue(run.steers[0].late_answer)

    async def test_stale_question_id_becomes_late_steer_not_answer(self) -> None:
        run = _live()
        with patch.object(ask, "ASK_MAIN_TIMEOUT_SECONDS", 0.01):
            await ask._ask_main("第一个问题", config=self._config())
        first_id = run.last_ask.question_id
        task = asyncio.create_task(ask._ask_main("第二个问题", config=self._config()))
        await self._wait_question(run)
        self.assertEqual(await ask.reply(THREAD, "w1", "答第一个", first_id), sc.OUTCOME_ANSWER_AS_STEER)
        self.assertIsNotNone(run.question)
        self.assertEqual(await ask.reply(THREAD, "w1", "答第二个", run.question.question_id), sc.OUTCOME_ANSWERED)
        self.assertEqual(await task, "主 Agent 回答：答第二个")
        # 已回答的问题不是超时：再 reply 不再改作插话。
        self.assertEqual(await ask.reply(THREAD, "w1", "再答一次"), sc.ERR_NOT_WAITING)

    async def test_question_taken_by_ended_turn_is_reopened_once(self) -> None:
        run = _live()
        task = asyncio.create_task(ask._ask_main("要不要改？", config=self._config()))
        await self._wait_question(run)
        token = current_stream_id.set("stream-gone")
        try:
            self.assertEqual(len(bg.take_finished(THREAD)), 1)
        finally:
            current_stream_id.reset(token)
        # 取走它的那一轮已经不在了、问题还在等：重新算待送达，唤醒下一轮；只重发一次。
        self.assertTrue(bg.has_undelivered(THREAD))
        self.assertEqual(len(bg.take_finished(THREAD)), 1)
        self.assertFalse(bg.has_undelivered(THREAD))
        await ask.reply(THREAD, "w1", "改")
        await task

    async def test_user_round_has_no_ask_main(self) -> None:
        from app.agent.subagent_runtime import lifecycle

        stub = MagicMock(dialog=True, background=True, source=FROM_USER)
        self.assertEqual(lifecycle.tools_for(stub, []), [])
        stub.source = FROM_MAIN
        self.assertEqual([tool.name for tool in lifecycle.tools_for(stub, [])], [sc.ASK_MAIN_TOOL_NAME])

    async def test_limits_and_unavailable(self) -> None:
        self.assertEqual(await ask._ask_main("q", config=self._config("nobody")), ask.NO_CHANNEL_TEXT)
        run = _live()
        run.asks = sc.ASK_MAIN_MAX_PER_RUN
        self.assertEqual(await ask._ask_main("q", config=self._config()), ask.LIMIT_TEXT)
        self.assertEqual(await ask.reply(THREAD, "nobody", "x"), sc.ERR_NOT_WAITING)


class DelegateDialogTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        _reset()
        self.registry = SubAgentRegistry()
        self.registry.register(
            SubAgentSpec(name="talker", description="可对话", steerable=True, dialog=True, interactive=True)
        )
        self.registry.register(SubAgentSpec(name="mute", description="不可对话"))
        cancel_state._stream_cancel_events[STREAM] = asyncio.Event()
        self.tokens = (current_thread_id.set(THREAD), current_stream_id.set(STREAM))
        self.states: list[dict] = []
        self.answers = iter(["第一轮结论", "追问答复", "用户续聊答复"])

    def tearDown(self) -> None:
        current_stream_id.reset(self.tokens[1])
        current_thread_id.reset(self.tokens[0])
        cancel_state._stream_cancel_events.pop(STREAM, None)
        _reset()

    async def _consume(self, _graph, initial_state, *_args, **_kwargs):
        self.states.append(initial_state)
        return {"messages": [*initial_state["messages"], AIMessage(content=next(self.answers))], "iteration": 1}

    def _patches(self):
        return (
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch("app.tools.delegate_run.consume_subagent_events", new=self._consume),
            patch("app.tools.delegate_run.dispatch", new=AsyncMock()),
            patch("app.tools.delegate_run.record_subagent_run"),
            patch("app.tools.delegate_run._discard_browser_scope", new=AsyncMock()),
            patch("app.tools.delegate._resolve_subagent_vision", new=AsyncMock(return_value=False)),
        )

    async def _drain_jobs(self) -> None:
        for job in list(bg._threads.get(THREAD, bg._ThreadJobs()).jobs.values()):
            if job.task is not None:
                await job.task

    async def test_message_resumes_same_instance_and_user_dialog_is_silent(self) -> None:
        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5]:
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            first = await tool.ainvoke({"name": "talker", "task": "调研", "wait": True}, config=_config("w1"))
            self.assertTrue(first.startswith("第一轮结论"))
            self.assertIn('action="message", worker_id="w1"', first)
            steer = json.loads(
                await tool.ainvoke({"action": "steer", "worker_id": "w1", "message": "x"}, config=_config("s"))
            )
            self.assertEqual(steer["error"]["code"], sc.ERR_NOT_RUNNING)

            resumed = json.loads(
                await tool.ainvoke(
                    {"action": "message", "worker_id": "w1", "message": "再查一下 B"}, config=_config("w2")
                )
            )
            self.assertEqual(resumed["outcome"], sc.OUTCOME_RESUMED)
            await self._drain_jobs()
            history = [message.content for message in self.states[1]["messages"]]
            self.assertIn("第一轮结论", history)
            self.assertIn("再查一下 B", history[-1])
            self.assertEqual(self.states[1]["subagent_instance_id"], self.states[0]["subagent_instance_id"])
            delivered = bg.take_finished(THREAD)[0]
            self.assertIn("追问答复", delivered["answer"])
            self.assertEqual(delivered["title"], "调研 · 追问")

            instance = self.states[0]["subagent_instance_id"]
            by_user = json.loads(await delegate_dialog.message(THREAD, instance, "用户追问", source=FROM_USER))
            self.assertEqual(by_user["outcome"], sc.OUTCOME_RESUMED)
            await self._drain_jobs()
        self.assertEqual(bg.take_finished(THREAD), [])
        note = user_dialog.drain(THREAD)
        self.assertIn("用户续聊答复", note)
        self.assertIn("rounds: 1,", note)
        self.assertEqual(user_dialog.drain(THREAD), "")

    async def test_message_errors(self) -> None:
        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5]:
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            muted = await tool.ainvoke({"name": "mute", "task": "调研", "wait": True}, config=_config("m1"))
            self.assertEqual(muted, "第一轮结论")
            gone = json.loads(
                await tool.ainvoke({"action": "message", "worker_id": "m1", "message": "x"}, config=_config("m2"))
            )
            self.assertEqual(gone["error"]["code"], sc.ERR_INSTANCE_UNAVAILABLE)
        _live("busy")
        busy = json.loads(await delegate_dialog.message(THREAD, "busy", "x"))
        self.assertEqual(busy["error"]["code"], sc.ERR_NOT_IDLE)

    async def test_resume_failing_before_start_reparks_instance(self) -> None:
        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5]:
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            await tool.ainvoke({"name": "talker", "task": "调研", "wait": True}, config=_config("w1"))
            with (
                patch("app.tools.delegate_run.SubagentRun.emit_spawned", side_effect=RuntimeError("boom")),
                self.assertRaises(RuntimeError),
            ):
                await delegate_dialog.message(THREAD, "w1", "追问", wait=True)
        self.assertIsNotNone(registry.find_idle(THREAD, "w1"))
        self.assertFalse(registry.reserved(THREAD, "w1"))

    async def test_outer_cancel_during_resume_restores_previous_round(self) -> None:
        async def cancelled(*_args, **_kwargs):
            raise asyncio.CancelledError

        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5]:
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            await tool.ainvoke({"name": "talker", "task": "调研", "wait": True}, config=_config("w1"))
            with (
                patch("app.tools.delegate_run.consume_subagent_events", new=cancelled),
                self.assertRaises(asyncio.CancelledError),
            ):
                await delegate_dialog.message(THREAD, "w1", "追问", wait=True)
        idle = registry.find_idle(THREAD, "w1")
        self.assertIsNotNone(idle)
        self.assertIn("第一轮结论", [m.content for m in idle.template.final_state["messages"]])


if __name__ == "__main__":
    unittest.main()
