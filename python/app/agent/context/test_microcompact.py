"""Tests for pre-compaction microcompaction (tool-result dehydration)."""

from __future__ import annotations

import unittest

from app.agent.context.config import (
    MICROCOMPACT_RECENT_PROTECTED_MESSAGES,
    MICROCOMPACT_TOOL_RESULT_MAX_CHARS,
)
from app.agent.context.microcompact import largest_tool_result, microcompact_history
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage


class MicrocompactHistoryTests(unittest.TestCase):
    def _huge(self, n: int) -> str:
        return "x" * n

    def test_oversized_old_tool_result_is_dehydrated(self) -> None:
        big = self._huge(MICROCOMPACT_TOOL_RESULT_MAX_CHARS * 4)
        messages = [
            HumanMessage(content="do it"),
            AIMessage(content="", tool_calls=[{"name": "grep", "args": {"mode": "files"}, "id": "call_1"}]),
            ToolMessage(content=big, tool_call_id="call_1"),
        ]
        # Pad with protected recent messages so the big one is not in the tail.
        messages += [HumanMessage(content=f"m{i}") for i in range(MICROCOMPACT_RECENT_PROTECTED_MESSAGES)]

        out, dehydrated = microcompact_history(messages)

        self.assertEqual(dehydrated, 1)
        tool_msg = out[2]
        self.assertIsInstance(tool_msg, ToolMessage)
        self.assertLess(len(tool_msg.content), len(big))
        self.assertIn("dehydrated for compaction", tool_msg.content)
        self.assertIn("call_1", tool_msg.content)
        self.assertEqual(tool_msg.tool_call_id, "call_1")

    def test_recent_tool_results_are_protected(self) -> None:
        big = self._huge(MICROCOMPACT_TOOL_RESULT_MAX_CHARS * 4)
        # The oversized tool result sits within the protected recent window.
        messages = [HumanMessage(content="old")]
        messages += [ToolMessage(content=big, tool_call_id="recent")]

        out, dehydrated = microcompact_history(messages)

        self.assertEqual(dehydrated, 0)
        self.assertEqual(out[-1].content, big)

    def test_small_tool_results_untouched(self) -> None:
        small = "ok"
        messages = [
            ToolMessage(content=small, tool_call_id="c1"),
        ] + [HumanMessage(content=f"m{i}") for i in range(MICROCOMPACT_RECENT_PROTECTED_MESSAGES)]
        out, dehydrated = microcompact_history(messages)
        self.assertEqual(dehydrated, 0)
        self.assertEqual(out[0].content, small)

    def test_largest_tool_result_reports_source(self) -> None:
        messages = [
            ToolMessage(content="x" * 100, tool_call_id="a"),
            ToolMessage(content="y" * 500, tool_call_id="b"),
            HumanMessage(content="hi"),
        ]
        worst_id, worst_len = largest_tool_result(messages)
        self.assertEqual(worst_id, "b")
        self.assertEqual(worst_len, 500)

    def test_empty_input(self) -> None:
        out, dehydrated = microcompact_history([])
        self.assertEqual(out, [])
        self.assertEqual(dehydrated, 0)


if __name__ == "__main__":
    unittest.main()
