"""工具参数"值缺失"兜底修复与参数不合法分流（2026-10-26 空字符串参数丢失死循环）。

覆盖：
- 扫描器只在字符串外 ``:`` 后紧跟 ``}`` / ``]`` / ``,`` 时补 ``""``，跨片同样生效，合法 JSON 原样不动；
- 流式 done 边界：缺值调用补齐后放行、LangChain 聚合出删除操作，并记修复日志；
- 结构完整但仍不合法的参数归为 invalid_tool_args（不抛错，挂到收尾 chunk）；真截断照旧抛错；
- 回放：现场 366 字符坏参数能解析成删除操作。
"""

from __future__ import annotations

import json
import tempfile
import unittest
from functools import reduce
from operator import add
from pathlib import Path
from typing import Any

from app.llm.proxy import stream_events as stream_events_mod
from app.llm.proxy.context_dump import TOOL_DELTAS_SUFFIX, note_capture_tool_deltas
from app.llm.proxy.tool_args_repair import ToolArgsScanner, is_structurally_complete, repair_missing_values
from app.llm.proxy.tool_call import parse_arguments
from app.llm.proxy.tool_call_guard import INVALID_TOOL_ARGS_KWARG, IncompleteToolCallError

# 现场形态：删除 peer_message.rs 中一个函数，new_text 的空字符串在上游丢失。
_REMOVED_FN = "    pub fn unmark_replied(&mut self, id: &str) {\n        self.replied.remove(id);\n    }\n"
_BAD_PREFIX = json.dumps({"action": "modify", "path": "src-tauri/src/peer_message.rs", "old_text": _REMOVED_FN})[:-1]
_BAD_ARGS = _BAD_PREFIX + ', "new_text": }'


def _tool_event(args: str, *, name: str | None = "text_file", call_id: str = "call_1") -> dict[str, Any]:
    function: dict[str, Any] = {"arguments": args}
    if name is not None:
        function["name"] = name
    return {"type": "delta", "tool_calls": [{"index": 0, "id": call_id, "function": function}]}


def _run_events(events: list[dict[str, Any]]) -> list[Any]:
    acc: dict[int, dict] = {}
    chunks: list[Any] = []
    for event in events:
        for chunk, _ in stream_events_mod._iter_event_chunks(event, acc):
            if chunk is stream_events_mod._STREAM_DONE:
                return chunks
            chunks.append(chunk)
    return chunks


def _aggregate(chunks: list[Any]) -> Any:
    return reduce(add, [chunk.message for chunk in chunks])


class ScannerTests(unittest.TestCase):
    def test_missing_value_before_closing_brace_is_filled(self) -> None:
        repaired, count = repair_missing_values('{"a": "x", "new_text": }')
        self.assertEqual(count, 1)
        self.assertEqual(json.loads(repaired), {"a": "x", "new_text": ""})

    def test_missing_value_before_bracket_and_comma(self) -> None:
        self.assertEqual(json.loads(repair_missing_values('{"a": , "b": 1}')[0]), {"a": "", "b": 1})
        nested = '{"edits": [{"old_text": "x", "new_text": }]}'
        self.assertEqual(json.loads(repair_missing_values(nested)[0])["edits"][0]["new_text"], "")

    def test_gap_split_across_fragments(self) -> None:
        scanner = ToolArgsScanner()
        text = scanner.feed('{"old_text": "a", "new_text":  ') + scanner.feed("\n}")
        self.assertEqual(scanner.repaired, 1)
        self.assertEqual(json.loads(text)["new_text"], "")

    def test_lookalike_inside_string_untouched(self) -> None:
        raw = json.dumps({"old_text": 'x = {"k": }, "q\\": ]', "new_text": "y"})
        self.assertEqual(repair_missing_values(raw), (raw, 0))

    def test_valid_json_untouched_even_when_split(self) -> None:
        raw = json.dumps({"action": "modify", "edits": [{"old_text": "a:\\b", "new_text": ""}], "n": [1, {}]})
        scanner = ToolArgsScanner()
        rebuilt = "".join(scanner.feed(raw[i : i + 3]) for i in range(0, len(raw), 3))
        self.assertEqual(rebuilt, raw)
        self.assertEqual(scanner.repaired, 0)

    def test_structural_completeness(self) -> None:
        self.assertTrue(is_structurally_complete('{"a": "x" "b": 1}'))
        self.assertFalse(is_structurally_complete('{"a": "x'))
        self.assertFalse(is_structurally_complete('{"a": {"b": 1}'))


class ParseArgumentsRepairTests(unittest.TestCase):
    def test_field_replay_parses_as_deletion(self) -> None:
        args = parse_arguments(_BAD_ARGS)
        self.assertEqual(args["old_text"], _REMOVED_FN)
        self.assertEqual(args["new_text"], "")

    def test_unrepairable_still_empty_dict(self) -> None:
        self.assertEqual(parse_arguments("not-json"), {})


class StreamRepairTests(unittest.TestCase):
    def test_missing_value_repaired_and_aggregated_as_deletion(self) -> None:
        events = [_tool_event(_BAD_PREFIX + ', "new_text": '), _tool_event("}", name=None), {"type": "done"}]
        with self.assertLogs("app.llm.proxy.tool_call_guard", level="WARNING") as logs:
            chunks = _run_events(events)
        message = _aggregate(chunks)
        self.assertEqual(message.tool_calls[0]["args"]["new_text"], "")
        self.assertEqual(message.tool_calls[0]["args"]["old_text"], _REMOVED_FN)
        self.assertTrue(any("tool_args_empty_value_repaired" in line for line in logs.output))
        self.assertFalse(any("incomplete_tool_call" in line for line in logs.output))
        self.assertFalse(any(_REMOVED_FN.strip() in line for line in logs.output))

    def test_gap_inside_single_fragment(self) -> None:
        message = _aggregate(_run_events([_tool_event(_BAD_ARGS), {"type": "done"}]))
        self.assertEqual(message.tool_calls[0]["args"]["new_text"], "")

    def test_structurally_complete_invalid_args_reported_not_raised(self) -> None:
        bad = '{"action": "modify", "path": "a.txt" "old_text": "x"}'
        chunks = _run_events([_tool_event(bad), {"type": "done"}])
        message = _aggregate(chunks)
        invalid = message.additional_kwargs[INVALID_TOOL_ARGS_KWARG]
        self.assertEqual(len(invalid), 1)
        self.assertEqual(invalid[0]["id"], "call_1")
        self.assertEqual(invalid[0]["name"], "text_file")
        self.assertIn("line 1", invalid[0]["error"])
        self.assertTrue(invalid[0]["tail"].endswith('"x"}'))

    def test_real_truncation_still_raises(self) -> None:
        with self.assertRaises(IncompleteToolCallError):
            _run_events([_tool_event('{"action": "modify", "old_text": "abc'), {"type": "done"}])
        with self.assertRaises(IncompleteToolCallError):
            _run_events([_tool_event('{"action": "modify", "edits": [{"old_text": "a"}'), {"type": "done"}])

    def test_pending_value_at_end_is_truncation(self) -> None:
        """停在 ``"new_text": `` 且没有收尾括号：与截断无法区分，不补值。"""
        with self.assertRaises(IncompleteToolCallError):
            _run_events([_tool_event(_BAD_PREFIX + ', "new_text": '), {"type": "done"}])


class CaptureToolDeltasTests(unittest.TestCase):
    def test_raw_deltas_recorded_only_when_capture_on(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            round_path = Path(tmp) / "round-0001.json"
            note_capture_tool_deltas(None, _tool_event(_BAD_ARGS))
            note_capture_tool_deltas(round_path, {"type": "delta", "delta": "text only"})
            target = Path(tmp) / ("round-0001" + TOOL_DELTAS_SUFFIX)
            self.assertFalse(target.exists())
            note_capture_tool_deltas(round_path, _tool_event(_BAD_ARGS))
            recorded = [json.loads(line) for line in target.read_text(encoding="utf-8").splitlines()]
        # 记的是未修复的原始片段。
        self.assertEqual(recorded[0][0]["function"]["arguments"], _BAD_ARGS)


if __name__ == "__main__":
    unittest.main()
