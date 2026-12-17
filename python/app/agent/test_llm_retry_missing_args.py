"""重试守卫复核结果里的工具调用参数（2026-11-13 兜底模型空参数现场）。

- 重试后结果里的调用仍是 ``{}`` / 缺必需字段，不算「恢复」，照样按失败处理；
- 连续 ``MISSING_ARGS_STOP_AFTER`` 次都是这类失败（哪怕换了工具名）就不再原样重发；
- done 边界已判为 JSON 写坏的调用（``INVALID_TOOL_ARGS_KWARG``）不在此列，交给工具节点回错误。
"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.agent import llm_retry
from app.agent.constants import LLM_RETRY_BACKOFF_SECONDS, MISSING_ARGS_STOP_AFTER, RETRY_SOURCE_AGENT
from app.agent.llm_retry import ainvoke_with_retry
from app.llm.proxy.tool_call_guard import (
    INVALID_TOOL_ARGS_KWARG,
    IncompleteToolCallError,
    is_missing_args_failure,
    raise_if_result_tool_calls_incomplete,
)
from app.primitives.messages import AIMessage

EMPTY_ARGS_LEN = 2


def _reply(name: str, args: dict, *, call_id: str = "call_1", **extra: object) -> AIMessage:
    return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": call_id}], additional_kwargs=extra)


COMPLETE = _reply("terminal", {"action": "execute", "command": "git status"})


class TestRaiseIfResultToolCallsIncomplete(unittest.TestCase):
    def test_empty_args_on_registered_tool_raise_with_missing_fields(self) -> None:
        with self.assertRaises(IncompleteToolCallError) as caught:
            raise_if_result_tool_calls_incomplete(_reply("terminal", {}))
        self.assertEqual(caught.exception.tool_name, "terminal")
        self.assertEqual(caught.exception.missing_fields, ("action",))
        self.assertEqual(caught.exception.args_len, EMPTY_ARGS_LEN)
        self.assertTrue(is_missing_args_failure(caught.exception))

    def test_missing_discriminator_raises(self) -> None:
        with self.assertRaises(IncompleteToolCallError):
            raise_if_result_tool_calls_incomplete(_reply("text_file", {"path": "a.txt"}))

    def test_complete_wrapped_and_unregistered_calls_pass(self) -> None:
        raise_if_result_tool_calls_incomplete(COMPLETE)
        raise_if_result_tool_calls_incomplete(_reply("terminal", {"input": '{"action": "read"}'}))
        raise_if_result_tool_calls_incomplete(_reply("browser_close", {}))
        raise_if_result_tool_calls_incomplete("plain text result")

    def test_calls_already_rejected_as_invalid_json_are_skipped(self) -> None:
        invalid = [{"index": 0, "id": "call_1", "name": "text_file", "error": "x", "tail": "}"}]
        raise_if_result_tool_calls_incomplete(_reply("text_file", {}, **{INVALID_TOOL_ARGS_KWARG: invalid}))

    def test_half_json_truncation_is_not_a_missing_args_failure(self) -> None:
        truncated = IncompleteToolCallError("incomplete_tool_call: x", tool_name="text_file", args_len=100)
        self.assertFalse(is_missing_args_failure(truncated))
        self.assertFalse(is_missing_args_failure(RuntimeError("other")))


class TestRetryChecksResultArguments(unittest.IsolatedAsyncioTestCase):
    async def test_still_empty_result_is_not_recovered(self) -> None:
        invoke = AsyncMock(side_effect=[_reply("terminal", {}), COMPLETE])
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()) as emit,
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            result = await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT)
        self.assertIs(result, COMPLETE)
        self.assertEqual(invoke.await_count, 2)
        emit.assert_awaited_once()

    async def test_consecutive_missing_args_across_tools_stop_early(self) -> None:
        # 现场形态：先 text_file({})，重试后 terminal({})——签名不同，也要算作同一种失败连续出现。
        replies = [_reply("text_file", {}), _reply("terminal", {}), COMPLETE]
        invoke = AsyncMock(side_effect=replies)
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            with self.assertRaises(IncompleteToolCallError) as caught:
                await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT)
        self.assertLess(MISSING_ARGS_STOP_AFTER, 1 + len(LLM_RETRY_BACKOFF_SECONDS))
        self.assertEqual(invoke.await_count, MISSING_ARGS_STOP_AFTER)
        self.assertEqual(caught.exception.tool_name, "terminal")

    async def test_other_failure_in_between_resets_the_missing_args_streak(self) -> None:
        replies = [
            _reply("terminal", {}),
            RuntimeError("upstream_disconnect mid-stream"),
            _reply("terminal", {}),
            COMPLETE,
        ]
        invoke = AsyncMock(side_effect=replies)
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            result = await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT)
        self.assertIs(result, COMPLETE)
        self.assertEqual(invoke.await_count, len(replies))

    async def test_invalid_json_result_is_returned_for_the_tool_node(self) -> None:
        invalid = [{"index": 0, "id": "call_1", "name": "text_file", "error": "x", "tail": "}"}]
        reply = _reply("text_file", {}, **{INVALID_TOOL_ARGS_KWARG: invalid})
        invoke = AsyncMock(return_value=reply)
        result = await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT)
        self.assertIs(result, reply)
        self.assertEqual(invoke.await_count, 1)
