"""Full-context dump compare helpers."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from app.llm.proxy.context import current_request_purpose
from app.llm.proxy.context_dump import build_compare_index, diff_compare, dump_full_context


def _payload(messages, *, epoch=3, tools=None, system_fp="sys-a"):
    return {
        "conversation_id": "thread-compare",
        "cache_epoch": epoch,
        "messages": messages,
        "extra": {"tools": tools or [{"name": "shell"}]},
        "context_meta": {
            "system_fingerprint": system_fp,
            "tools_fingerprint": "tools-a",
            "history_prefix_fingerprint": "hist-a",
            "structure_fingerprint": "struct-a",
            "skill_system_chars": 0,
            "skill_tool_message_chars": 12,
            "cache_boundary_reasons": [],
        },
    }


class ContextDumpTests(unittest.TestCase):
    def test_append_only_keeps_prefix_stable(self) -> None:
        first = build_compare_index(
            _payload(
                [
                    {"role": "system", "content": "rules"},
                    {"role": "user", "content": "go"},
                ]
            )
        )
        second = build_compare_index(
            _payload(
                [
                    {"role": "system", "content": "rules"},
                    {"role": "user", "content": "go"},
                    {"role": "assistant", "content": "ok"},
                    {"role": "tool", "content": "done"},
                ]
            )
        )
        delta = diff_compare(first, second)
        self.assertFalse(delta["system_changed"])
        self.assertTrue(delta["prefix_stable"])
        self.assertIsNone(delta["first_changed_index"])
        self.assertEqual(delta["appended_indexes"], [2, 3])
        self.assertEqual(delta["message_count_delta"], 2)

    def test_rewritten_history_marks_first_changed_index(self) -> None:
        first = build_compare_index(
            _payload(
                [
                    {"role": "system", "content": "rules"},
                    {"role": "user", "content": "go"},
                    {"role": "assistant", "content": "v1"},
                ]
            )
        )
        second = build_compare_index(
            _payload(
                [
                    {"role": "system", "content": "rules"},
                    {"role": "user", "content": "go"},
                    {"role": "assistant", "content": "v2"},
                    {"role": "tool", "content": "done"},
                ]
            )
        )
        delta = diff_compare(first, second)
        self.assertTrue(delta["prefix_stable"] is False)
        self.assertEqual(delta["first_changed_index"], 2)
        self.assertFalse(delta["system_changed"])

    def test_system_rewrite_is_flagged(self) -> None:
        first = build_compare_index(_payload([{"role": "system", "content": "A"}]))
        second = build_compare_index(_payload([{"role": "system", "content": "B"}]))
        delta = diff_compare(first, second)
        self.assertTrue(delta["system_changed"])
        self.assertEqual(delta["first_changed_index"], 0)

    def test_dump_writes_round_files_and_skips_purpose(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            first = dump_full_context(
                root,
                _payload([{"role": "system", "content": "rules"}, {"role": "user", "content": "go"}]),
                url="https://example.test/stream",
                stream=True,
            )
            second = dump_full_context(
                root,
                _payload(
                    [
                        {"role": "system", "content": "rules"},
                        {"role": "user", "content": "go"},
                        {"role": "assistant", "content": "ok"},
                    ]
                ),
                url="https://example.test/stream",
                stream=True,
            )
            self.assertIsNotNone(first)
            self.assertIsNotNone(second)
            index = json.loads((root / "thread-compare" / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(len(index["rounds"]), 2)
            self.assertTrue(index["rounds"][1]["prefix_stable"])
            self.assertEqual(index["rounds"][1]["appended_indexes"], [2])
            body = json.loads((root / "thread-compare" / "round-0002.json").read_text(encoding="utf-8"))
            self.assertEqual(body["payload"]["messages"][0]["content"], "rules")
            token = current_request_purpose.set("title")
            try:
                skipped = dump_full_context(
                    root,
                    _payload([{"role": "system", "content": "rules"}]),
                    url="https://example.test/stream",
                    stream=True,
                )
            finally:
                current_request_purpose.reset(token)
            self.assertIsNone(skipped)
            index = json.loads((root / "thread-compare" / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(len(index["rounds"]), 2)


if __name__ == "__main__":
    unittest.main()
