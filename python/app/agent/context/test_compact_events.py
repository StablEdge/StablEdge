"""``compact_done`` 事件 payload 序列化单测。"""

from __future__ import annotations

import unittest

from app.agent.context.compact import (
    COMPACT_PAYLOAD_ATTACHMENTS_TEXT,
    COMPACT_PAYLOAD_MESSAGES_COMPACTED,
    COMPACT_PAYLOAD_SUMMARY_TEXT,
    COMPACT_PAYLOAD_TOKENS_AFTER,
    COMPACT_PAYLOAD_TOKENS_BEFORE,
    CompactResult,
    compact_done_payload,
)
from app.primitives.messages import HumanMessage


class CompactDonePayloadTests(unittest.TestCase):
    def test_payload_contains_all_fields(self) -> None:
        result = CompactResult(
            summary_text="Handoff State: ...",
            messages_compacted=87,
            tokens_before=190_000,
            tokens_after=4_200,
            attachments=[HumanMessage(content="<system-reminder>skills</system-reminder>")],
        )
        payload = compact_done_payload(result)
        self.assertEqual(payload[COMPACT_PAYLOAD_TOKENS_BEFORE], 190_000)
        self.assertEqual(payload[COMPACT_PAYLOAD_TOKENS_AFTER], 4_200)
        self.assertEqual(payload[COMPACT_PAYLOAD_MESSAGES_COMPACTED], 87)
        self.assertEqual(payload[COMPACT_PAYLOAD_SUMMARY_TEXT], "Handoff State: ...")
        self.assertEqual(
            payload[COMPACT_PAYLOAD_ATTACHMENTS_TEXT],
            "<system-reminder>skills</system-reminder>",
        )

    def test_multiple_attachments_joined(self) -> None:
        result = CompactResult(
            summary_text="s",
            attachments=[HumanMessage(content="a"), HumanMessage(content="b")],
        )
        payload = compact_done_payload(result)
        self.assertEqual(payload[COMPACT_PAYLOAD_ATTACHMENTS_TEXT], "a\n\nb")

    def test_no_attachments_yields_empty_text(self) -> None:
        payload = compact_done_payload(CompactResult(summary_text="s"))
        self.assertEqual(payload[COMPACT_PAYLOAD_ATTACHMENTS_TEXT], "")


if __name__ == "__main__":
    unittest.main()
