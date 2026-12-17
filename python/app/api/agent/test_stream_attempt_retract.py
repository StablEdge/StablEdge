"""stream_routes 把 `llm_attempt_retract` 翻成 `token_retract(scope=attempt)`（UPSTREAM_TOOL_CALL_INVALID）。

- 自动重试：失败那次迭代的撤回帧排在 `llm_retry` 之前，指向失败那次的 model_iteration_id；
- 最终失败：撤回帧排在 error 帧之前，error 帧带稳定码与 retryable；
- 只发给声明 retractable_text 的消费方、只认主 agent 节点。
"""

from __future__ import annotations

import asyncio
import json
import logging
import unittest
from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import patch

from app.agent.constants import CUSTOM_EVENT_LLM_RETRY
from app.agent.eventbus.constants import DATA_CONTINUATION
from app.agent.eventbus.names import CUSTOM_EVENT_OUTPUT_LIMIT_REACHED, CUSTOM_EVENT_OUTPUT_LIMIT_STATUS
from app.agent.eventbus.testing import LcReplayMixin
from app.agent.llm_retry_codes import CODE_UPSTREAM_TOOL_CALL_INVALID, CUSTOM_EVENT_LLM_ATTEMPT_RETRACT
from app.api.agent import stream_routes
from app.api.agent.sse import SSE
from app.api.agent.stream_event_policy import TOKEN_RETRACT_SCOPE_ATTEMPT, attempt_retract_frame
from app.llm.proxy.errors import error_from_event

_AGENT = {"langgraph_node": "agent"}


class _Chunk:
    def __init__(self, content: str) -> None:
        self.content = content
        self.additional_kwargs: dict[str, Any] = {}
        self.tool_call_chunks: list[dict] = []
        self.tool_calls: list[dict] = []


class _Graph(LcReplayMixin):
    def __init__(self, events: list[dict], error: BaseException | None = None) -> None:
        self._events, self._error = events, error

    def astream_events(self, _state: dict, *, config: dict, version: str) -> AsyncIterator[dict]:
        async def _iter() -> AsyncIterator[dict]:
            for evt in self._events:
                yield evt
            if self._error is not None:
                raise self._error

        return _iter()


def _start() -> dict:
    return {"event": "on_chat_model_start", "name": "chat", "metadata": dict(_AGENT)}


def _text(text: str) -> dict:
    return {"event": "on_chat_model_stream", "name": "chat", "metadata": dict(_AGENT), "data": {"chunk": _Chunk(text)}}


def _custom(name: str, data: dict, node: str = "agent") -> dict:
    return {"event": "on_custom_event", "name": name, "metadata": {"langgraph_node": node}, "data": data}


def _retract(node: str = "agent") -> dict:
    return _custom(CUSTOM_EVENT_LLM_ATTEMPT_RETRACT, {"code": CODE_UPSTREAM_TOOL_CALL_INVALID}, node)


def _invalid_error() -> BaseException:
    # DAB efc0f44 契约的完整流式帧；upstream_service 用占位值，不参与判断。
    return error_from_event(
        {
            "type": "error",
            "error": "empty tool name",
            "code": CODE_UPSTREAM_TOOL_CALL_INVALID,
            "message": "empty tool name",
            "retryable": True,
            "upstream_service": "any-upstream",
            "details": {"reason": "empty_tool_name", "block_index": 0},
            "request_id": "req-1",
            "attempt_id": "att-1",
            "revisions": {"skill_catalog": 3},
        }
    )


async def _run(events: list[dict], *, error: BaseException | None = None, **state: Any) -> list[dict]:
    with patch.object(stream_routes, "drain_agent_outputs", return_value=[]):
        frames = [
            frame
            async for frame in stream_routes._react_event_stream(
                graph=_Graph(events, error),
                initial_state=dict(state),
                config_dict={},
                cancel_event=asyncio.Event(),
                thread_id="t-retract",
                log=logging.getLogger("test.attempt-retract"),
            )
        ]
    return [json.loads(frame[len("data: ") :].strip()) for frame in frames]


def _relevant(payloads: list[dict]) -> list[dict]:
    kinds = {SSE.TOKEN, SSE.TOKEN_RETRACT, SSE.LLM_RETRY, SSE.ERROR, SSE.DONE}
    return [p for p in payloads if p["type"] in kinds]


class TestAttemptRetractStream(unittest.IsolatedAsyncioTestCase):
    async def test_retry_retracts_failed_iteration_before_llm_retry(self) -> None:
        events = [
            _start(),
            _text("半截"),
            _retract(),
            _custom(CUSTOM_EVENT_LLM_RETRY, {"source": "agent", "attempt": 1, "max_attempts": 1}),
            _start(),
            _text("重试后的回答"),
        ]
        payloads = _relevant(await _run(events, retractable_text=True))
        self.assertEqual(
            [p["type"] for p in payloads], [SSE.TOKEN, SSE.TOKEN_RETRACT, SSE.LLM_RETRY, SSE.TOKEN, SSE.DONE]
        )
        failed, retract, retried = payloads[0], payloads[1], payloads[3]
        self.assertEqual(retract["model_iteration_id"], failed["model_iteration_id"])
        self.assertEqual(retract["scope"], TOKEN_RETRACT_SCOPE_ATTEMPT)
        self.assertNotEqual(retried["model_iteration_id"], failed["model_iteration_id"])

    async def test_final_failure_retracts_before_error_frame(self) -> None:
        events = [_start(), _text("半截"), _retract()]
        payloads = _relevant(await _run(events, error=_invalid_error(), retractable_text=True))
        self.assertEqual([p["type"] for p in payloads], [SSE.TOKEN, SSE.TOKEN_RETRACT, SSE.ERROR])
        self.assertEqual(payloads[2]["code"], CODE_UPSTREAM_TOOL_CALL_INVALID)
        self.assertIs(payloads[2]["retryable"], True)

    async def test_consumers_without_retractable_text_never_see_the_frame(self) -> None:
        payloads = await _run([_start(), _text("半截"), _retract()], error=_invalid_error())
        self.assertNotIn(SSE.TOKEN_RETRACT, [p["type"] for p in payloads])


class TestOutputContinuationStream(unittest.IsolatedAsyncioTestCase):
    """P-040c：续写调用（data.continuation）不新开迭代；状态与用满提示透传成 status / output_limit_reached 帧。"""

    async def test_continuation_run_stays_in_current_iteration(self) -> None:
        continued = {**_start(), "bus_data": {DATA_CONTINUATION: True}}
        payloads = _relevant(await _run([_start(), _text("前半"), continued, _text("后半"), _start(), _text("下一步")]))
        tokens = [p for p in payloads if p["type"] == SSE.TOKEN]
        self.assertEqual(tokens[0]["model_iteration_id"], tokens[1]["model_iteration_id"])
        self.assertNotEqual(tokens[1]["model_iteration_id"], tokens[2]["model_iteration_id"])

    async def test_status_and_reached_frames_pass_through(self) -> None:
        events = [
            _start(),
            _custom(CUSTOM_EVENT_OUTPUT_LIMIT_STATUS, {"text": "@i18n:status.llmContinuation"}),
            _custom(CUSTOM_EVENT_OUTPUT_LIMIT_REACHED, {}),
        ]
        payloads = await _run(events)
        self.assertIn({"type": SSE.STATUS, "text": "@i18n:status.llmContinuation"}, payloads)
        self.assertIn(SSE.OUTPUT_LIMIT_REACHED, [p["type"] for p in payloads])


class TestAttemptRetractFrame(unittest.TestCase):
    def test_only_agent_node_with_iteration_and_retractable_consumer(self) -> None:
        name = CUSTOM_EVENT_LLM_ATTEMPT_RETRACT
        self.assertIsNotNone(attempt_retract_frame(name, "agent", "it-1", True))
        self.assertIsNone(attempt_retract_frame(name, "harness_start", "it-1", True))
        self.assertIsNone(attempt_retract_frame(name, "agent", "", True))
        self.assertIsNone(attempt_retract_frame(name, "agent", "it-1", False))
        self.assertIsNone(attempt_retract_frame(CUSTOM_EVENT_LLM_RETRY, "agent", "it-1", True))


if __name__ == "__main__":
    unittest.main()
