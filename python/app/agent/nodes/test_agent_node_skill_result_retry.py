"""Q279：DAB 拒收某个 Skill 工具结果时，换成占位文本、换 epoch 后自动重发一次。

覆盖：流式（SSE error 帧）与非流式（HTTP 400 body）都触发「替换 + 重发一次」；重发成功时
占位文本写回 graph state；重发再失败 / 拿不到 tool_use_id 时结束这一轮并给出本地错误码；
配对类错误不走这套。全部合成样本。
"""

from __future__ import annotations

import json
import logging
import unittest
from typing import Any
from unittest.mock import AsyncMock, patch

import httpx

from app.agent import custom_event_dispatch
from app.agent.context.cache_metadata import fingerprint
from app.agent.llm_retry import LLMRetryExhausted
from app.agent.model_failover import classify_failover_reason
from app.agent.nodes import agent_node as agent_node_module
from app.agent.nodes.agent_node import make_agent_node
from app.agent.skill_result_constants import (
    CODE_SKILL_RESULT_RETRY_FAILED,
    CODE_SKILL_RESULT_UNLOCATABLE,
    CUSTOM_EVENT_SKILL_RESULT_WITHHELD,
    EVENT_FIELD_CALL_IDS,
    EVENT_FIELD_MODEL_CONTENT,
    SKILL_RESULT_RETRY_LIMIT,
    SKILL_RESULT_WITHHELD_PLACEHOLDER,
    SKILL_TOOL_NAME,
)
from app.agent.skill_result_retry import skill_result_turn_error
from app.llm.proxy.context import current_cache_epoch, current_cache_metadata_capability
from app.llm.proxy.errors import BackendProxyHttpError, error_from_event, error_from_response
from app.llm.proxy.serialization import messages_to_dicts
from app.llm.proxy.skill_validation import CODE_TOOL_PAIR_INVALID
from app.llm.proxy.upstream_error import CATEGORY_DAB_ENCRYPTION_SKILL
from app.primitives.messages import AIMessage, HumanMessage, RemoveMessage, SystemMessage, ToolMessage
from app.runtime.context import current_thread_id

SKILL_CALL_ID = "call_skill_1"
SECOND_SKILL_CALL_ID = "call_skill_2"
SCRIPT_CALL_ID = "call_skill_script"
OTHER_CALL_ID = "call_read_1"
SKILL_BODY = "synthetic skill result body"
OTHER_BODY = "synthetic file listing"


def _envelope(details: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {
        "error": "synthetic skill result rejected",
        "status": 400,
        "category": CATEGORY_DAB_ENCRYPTION_SKILL,
        "code": "SYNTHETIC_SKILL_RESULT_INVALID",
        "details": details,
        "retryable": False,
        **extra,
    }


def _stream_error(details: dict[str, Any], **extra: Any) -> BaseException:
    return error_from_event({"type": "error", **_envelope(details, **extra)})


def _http_error(details: dict[str, Any]) -> BaseException:
    body = json.dumps({"detail": _envelope(details)}).encode()
    return error_from_response(httpx.Response(400, content=body))


class _FakeBound:
    def __init__(self, recorder: dict, failures: list[BaseException]) -> None:
        self._recorder = recorder
        self._failures = failures

    def bind(self, **_kwargs):
        return self

    async def ainvoke(self, messages):
        self._recorder["epochs"].append(current_cache_epoch.get())
        self._recorder["sent"].append([m for m in messages if not isinstance(m, SystemMessage)])
        tool_texts = {m.tool_call_id: m.content for m in messages if isinstance(m, ToolMessage)}
        self._recorder["tool_texts"].append(tool_texts)
        if self._failures:
            raise self._failures.pop(0)
        return AIMessage(content="ok")


class _FakeLLM:
    def __init__(self, recorder: dict, failures: list[BaseException]) -> None:
        self._bound = _FakeBound(recorder, failures)

    def bind_tools(self, _tools):
        return self._bound


class _FakeEngine:
    def __init__(self, recorder: dict, failures: list[BaseException]) -> None:
        self._llm = _FakeLLM(recorder, failures)

    async def get_model(self, _model_id):
        return self._llm

    async def get_model_profile(self, _model_id):
        return {"context_window": 200_000}


class _FakePromptBuilder:
    _last_sent_delta: set[str] | None = None

    async def build(self, _state, _tools, model_key=None):  # noqa: ARG002
        return "system"


def _messages() -> list:
    calls = [
        {"id": SKILL_CALL_ID, "name": SKILL_TOOL_NAME, "args": {"skill_name": "synthetic"}},
        {"id": SECOND_SKILL_CALL_ID, "name": SKILL_TOOL_NAME, "args": {"skill_name": "s", "action": "read_file"}},
        {"id": SCRIPT_CALL_ID, "name": SKILL_TOOL_NAME, "args": {"skill_name": "s", "action": "run_script"}},
        {"id": OTHER_CALL_ID, "name": "file_list", "args": {"path": "."}},
    ]
    return [
        HumanMessage(content="hi", id="m-human"),
        AIMessage(content="", tool_calls=calls, id="m-ai"),
        ToolMessage(content=SKILL_BODY, tool_call_id=SKILL_CALL_ID, id="m-skill"),
        ToolMessage(content=SKILL_BODY, tool_call_id=SECOND_SKILL_CALL_ID, id="m-skill-2"),
        ToolMessage(content=SKILL_BODY, tool_call_id=SCRIPT_CALL_ID, id="m-script"),
        ToolMessage(content=OTHER_BODY, tool_call_id=OTHER_CALL_ID, id="m-other"),
    ]


def _state() -> dict:
    return {
        "messages": _messages(),
        "model_config": {"agent": "test-model"},
        "active_skills": [],
        "iteration": 0,
        "cache_epoch": 4,
    }


class AgentNodeSkillResultRetryTests(unittest.IsolatedAsyncioTestCase):
    async def _run(
        self, failures: list[BaseException], *, compacted: bool = False
    ) -> tuple[dict, dict | None, BaseException | None]:
        recorder: dict = {"epochs": [], "tool_texts": [], "sent": []}

        async def fake_compact(messages, _state, _engine, _registry, config=None, main_prefix=None):  # noqa: ARG001
            return list(messages), True, True, 0, False, None

        node = make_agent_node(
            engine=_FakeEngine(recorder, failures), tools=[], prompt_builder=_FakePromptBuilder(), skill_registry=None
        )
        proxy = AsyncMock()
        proxy.commit_cache_boundary.side_effect = lambda **kwargs: {
            "persisted": True,
            "cache_epoch": kwargs["final_epoch"],
        }
        capability = current_cache_metadata_capability.set(True)
        thread = current_thread_id.set("thread-skill-retry")
        update: dict | None = None
        error: BaseException | None = None
        emitted = AsyncMock()
        recorder["emitted"] = emitted
        try:
            with (
                patch("app.security_proxy.RustSecurityProxy", return_value=proxy),
                patch("app.agent.nodes.agent_node_invoke.emit_custom_event", emitted),
                patch.object(
                    agent_node_module, "_maybe_compact", fake_compact if compacted else agent_node_module._maybe_compact
                ),
            ):
                update = await node(_state())
        except Exception as exc:  # noqa: BLE001 - 断言具体类型在用例里做
            error = exc
        finally:
            current_thread_id.reset(thread)
            current_cache_metadata_capability.reset(capability)
        return recorder, update, error

    def _assert_withheld_resend(self, recorder: dict) -> None:
        first, second = recorder["tool_texts"]
        self.assertEqual(first[SKILL_CALL_ID], SKILL_BODY)
        self.assertEqual(second[SKILL_CALL_ID], SKILL_RESULT_WITHHELD_PLACEHOLDER)
        self.assertEqual(second[OTHER_CALL_ID], OTHER_BODY)
        self.assertEqual(recorder["epochs"], [4, 5])

    async def test_stream_rejection_withholds_and_resends_once(self) -> None:
        recorder, update, error = await self._run([_stream_error({"tool_use_ids": [SKILL_CALL_ID]})])
        self.assertIsNone(error)
        self._assert_withheld_resend(recorder)
        assert update is not None
        written = [m for m in update["messages"] if isinstance(m, ToolMessage)]
        self.assertEqual([(m.id, m.content) for m in written], [("m-skill", SKILL_RESULT_WITHHELD_PLACEHOLDER)])
        self.assertEqual(update["cache_epoch"], 5)
        names = [call.args[0] for call in recorder["emitted"].await_args_list]
        self.assertIn(CUSTOM_EVENT_SKILL_RESULT_WITHHELD, names)
        payload = next(
            c.args[1] for c in recorder["emitted"].await_args_list if c.args[0] == CUSTOM_EVENT_SKILL_RESULT_WITHHELD
        )
        self.assertEqual(payload[EVENT_FIELD_CALL_IDS], [SKILL_CALL_ID])
        self.assertEqual(payload[EVENT_FIELD_MODEL_CONTENT], SKILL_RESULT_WITHHELD_PLACEHOLDER)

    async def test_non_stream_rejection_withholds_and_resends_once(self) -> None:
        recorder, update, error = await self._run([_http_error({"tool_use_id": SKILL_CALL_ID})])
        self.assertIsNone(error)
        self._assert_withheld_resend(recorder)
        self.assertIsNotNone(update)

    async def test_second_rejection_ends_turn_with_local_code(self) -> None:
        failures = [_stream_error({"tool_use_ids": [SKILL_CALL_ID]}) for _ in range(SKILL_RESULT_RETRY_LIMIT + 1)]
        recorder, update, error = await self._run(failures)
        self.assertIsNone(update)
        self.assertIsInstance(error, BackendProxyHttpError)
        assert isinstance(error, BackendProxyHttpError)
        self.assertEqual(error.info.code, CODE_SKILL_RESULT_RETRY_FAILED)
        self.assertFalse(error.info.retryable)
        self.assertEqual(len(recorder["epochs"]), SKILL_RESULT_RETRY_LIMIT + 1)

    async def test_missing_ids_ends_turn_without_resend(self) -> None:
        recorder, update, error = await self._run([_stream_error({})])
        self.assertIsNone(update)
        assert isinstance(error, BackendProxyHttpError)
        self.assertEqual(error.info.code, CODE_SKILL_RESULT_UNLOCATABLE)
        self.assertEqual(recorder["epochs"], [4])

    async def test_unknown_ids_end_turn_without_resend(self) -> None:
        recorder, _update, error = await self._run([_stream_error({"tool_use_id": "call_not_in_history"})])
        assert isinstance(error, BackendProxyHttpError)
        self.assertEqual(error.info.code, CODE_SKILL_RESULT_UNLOCATABLE)
        self.assertEqual(recorder["epochs"], [4])

    def _withheld_frames(self, recorder: dict) -> list[list[str]]:
        return [
            c.args[1][EVENT_FIELD_CALL_IDS]
            for c in recorder["emitted"].await_args_list
            if c.args[0] == CUSTOM_EVENT_SKILL_RESULT_WITHHELD
        ]

    async def test_ids_outside_verbatim_results_are_unlocatable(self) -> None:
        """DAB 给的 id 落在普通工具或不透传的 Skill（run_script）结果上：不替换、不重发。"""
        for call_id in (OTHER_CALL_ID, SCRIPT_CALL_ID):
            recorder, update, error = await self._run([_stream_error({"tool_use_id": call_id})])
            self.assertIsNone(update)
            assert isinstance(error, BackendProxyHttpError)
            self.assertEqual(error.info.code, CODE_SKILL_RESULT_UNLOCATABLE)
            self.assertEqual(recorder["epochs"], [4])
            self.assertEqual(self._withheld_frames(recorder), [])

    async def test_second_rejection_of_another_result_is_withheld_before_ending(self) -> None:
        """S3：重发后被拒的是另一条结果：先换成占位并发帧（不再重发），再结束这一轮。"""
        failures = [
            _stream_error({"tool_use_ids": [SKILL_CALL_ID]}),
            _stream_error({"tool_use_ids": [SECOND_SKILL_CALL_ID]}),
        ]
        recorder, update, error = await self._run(failures)
        self.assertIsNone(update)
        assert isinstance(error, BackendProxyHttpError)
        self.assertEqual(error.info.code, CODE_SKILL_RESULT_RETRY_FAILED)
        self.assertEqual(len(recorder["epochs"]), SKILL_RESULT_RETRY_LIMIT + 1)
        self.assertEqual(self._withheld_frames(recorder), [[SKILL_CALL_ID], [SECOND_SKILL_CALL_ID]])

    async def test_recovery_after_withheld_resend_commits_placeholders(self) -> None:
        """S1：压缩过、第一次被拒、重发时重试耗尽：恢复卡提交的历史带占位，快照指纹与占位历史一致。"""
        exhausted = LLMRetryExhausted(TimeoutError("t"), source="agent", thread_id="t", model_key="m", retries=3)
        recorder, update, error = await self._run(
            [_stream_error({"tool_use_ids": [SKILL_CALL_ID]}), exhausted], compacted=True
        )
        self.assertIsNone(error)
        assert update is not None
        self.assertTrue(update["recoverable_model_failure"])
        self.assertIsInstance(update["messages"][0], RemoveMessage)
        committed = {m.tool_call_id: m.content for m in update["messages"] if isinstance(m, ToolMessage)}
        self.assertEqual(committed[SKILL_CALL_ID], SKILL_RESULT_WITHHELD_PLACEHOLDER)
        self.assertEqual(committed[OTHER_CALL_ID], OTHER_BODY)
        resent = recorder["sent"][-1]
        self.assertEqual(update["cache_snapshot"]["history_prefix_fingerprint"], fingerprint(messages_to_dicts(resent)))
        # 压缩本身推进一格，替换后再推进一格；提交的是重发那次的 epoch。
        self.assertEqual(update["cache_epoch"], recorder["epochs"][-1])
        self.assertEqual(recorder["epochs"][-1], recorder["epochs"][0] + 1)

    def test_skill_result_errors_never_fail_over(self) -> None:
        """S2：原始拒收与两个结束码都不换模型（换了发的也是同一份历史）。"""
        original = _stream_error({"tool_use_ids": [SKILL_CALL_ID]}, status=503, retryable=True)
        self.assertIsNone(classify_failover_reason(original))
        for code in (CODE_SKILL_RESULT_RETRY_FAILED, CODE_SKILL_RESULT_UNLOCATABLE):
            ended = skill_result_turn_error(original, code=code, detail="d")
            self.assertIsNone(classify_failover_reason(ended))

    async def test_withheld_frame_dispatch_failure_is_logged_as_warning(self) -> None:
        """S4：前端靠这帧写回持久历史，派发失败要记 warning。"""
        failing = AsyncMock(side_effect=RuntimeError("boom"))
        with (
            patch.object(custom_event_dispatch, "dispatch", failing),
            self.assertLogs(custom_event_dispatch.logger, level=logging.WARNING),
        ):
            await custom_event_dispatch.emit_custom_event(CUSTOM_EVENT_SKILL_RESULT_WITHHELD, {}, None, warn=True)

    async def test_tool_pair_error_keeps_original_behaviour(self) -> None:
        pair = _stream_error({"tool_use_ids": [SKILL_CALL_ID]}, code=CODE_TOOL_PAIR_INVALID)
        recorder, update, error = await self._run([pair])
        self.assertIsNone(update)
        self.assertIs(error, pair)
        self.assertEqual(recorder["epochs"], [4])


if __name__ == "__main__":
    unittest.main()
