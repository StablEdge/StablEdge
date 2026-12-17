"""`context/tool_turns.py` 单测：工具回合原子化的验收标准。

对齐 `联调/客户端职责与整改要求.md` §五 验收标准：

1. 触发裁剪后配对校验仍通过；
2. 裁剪后第一条消息不是孤儿 tool result；
3. 并行 2~10 个工具调用后裁剪，调用与结果仍完整；
4. 空 ID / 重复 ID / 缺失结果三类非法形态都被收口。
"""

from __future__ import annotations

import unittest

from app.agent.context.tool_turns import (
    MISSING_TOOL_RESULT_PLACEHOLDER,
    flatten_tool_turns,
    group_tool_turns,
    mask_tool_id,
    pairing_log_fields,
    repair_pairing,
    trim_to_budget,
    validate_pairing,
)
from app.primitives.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage


def _call(*ids: str, content: str = "") -> AIMessage:
    msg = AIMessage(content=content)
    msg.tool_calls = [{"id": i, "name": f"tool-{i}", "args": {}} for i in ids]
    return msg


def _result(tool_id: str, content: str = "ok") -> ToolMessage:
    return ToolMessage(content=content, tool_call_id=tool_id)


class GroupToolTurnsTests(unittest.TestCase):
    def test_parallel_calls_and_all_results_form_one_turn(self) -> None:
        messages = [
            HumanMessage(content="go"),
            _call("a", "b", "c"),
            _result("a"),
            _result("b"),
            _result("c"),
            AIMessage(content="done"),
        ]

        turns = group_tool_turns(messages)

        self.assertEqual([len(t.messages) for t in turns], [1, 4, 1])
        self.assertTrue(turns[1].is_tool_turn)
        self.assertFalse(any(t.orphan for t in turns))

    def test_result_without_call_is_flagged_orphan(self) -> None:
        turns = group_tool_turns([_result("gone"), HumanMessage(content="hi")])

        self.assertTrue(turns[0].orphan)
        self.assertFalse(turns[1].orphan)


class TrimToBudgetTests(unittest.TestCase):
    def test_never_splits_a_tool_turn(self) -> None:
        """预算刚好落在工具回合中间时，整个回合一起被丢弃。"""
        messages = [
            _call("a", content="x" * 100),
            _result("a", content="y" * 100),
            HumanMessage(content="z" * 100),
        ]

        result = trim_to_budget(messages, max_chars=250, max_messages=100)

        self.assertEqual([type(m) for m in result.messages], [HumanMessage])
        self.assertEqual(result.dropped_tool_turns, 1)
        report = validate_pairing(result.messages)
        self.assertTrue(report.ok)

    def test_first_message_is_never_an_orphan_result(self) -> None:
        messages = [
            HumanMessage(content="a" * 50),
            _call("t1", content="b" * 50),
            _result("t1", content="c" * 50),
            HumanMessage(content="d" * 50),
            _call("t2", content="e" * 50),
            _result("t2", content="f" * 50),
        ]

        for budget in range(20, 400, 17):
            trimmed = trim_to_budget(messages, max_chars=budget, max_messages=100).messages
            self.assertFalse(
                isinstance(trimmed[0], ToolMessage),
                f"budget={budget} produced a leading orphan tool result",
            )
            self.assertTrue(validate_pairing(trimmed).ok, f"budget={budget} broke pairing")

    def test_ten_parallel_results_survive_together(self) -> None:
        ids = [f"call-{i}" for i in range(10)]
        messages = [HumanMessage(content="go"), _call(*ids), *[_result(i) for i in ids]]

        trimmed = trim_to_budget(messages, max_chars=10_000, max_messages=100).messages

        self.assertTrue(validate_pairing(trimmed).ok)
        self.assertEqual(sum(1 for m in trimmed if isinstance(m, ToolMessage)), 10)

    def test_message_cap_also_respects_turn_atomicity(self) -> None:
        messages = [HumanMessage(content="go"), _call("a", "b"), _result("a"), _result("b")]

        # 条数上限 2 装不下 3 条的工具回合：回合不允许切开，于是最新回合整体
        # 保留（超上限但合法），更旧的 human 被丢弃。
        result = trim_to_budget(messages, max_chars=10_000, max_messages=2)

        self.assertTrue(result.kept_over_budget)
        self.assertEqual([type(m) for m in result.messages], [AIMessage, ToolMessage, ToolMessage])
        self.assertTrue(validate_pairing(result.messages).ok)

    def test_newest_turn_kept_even_when_over_budget(self) -> None:
        """残缺回合是硬错误，超预算只是软风险：宁可超预算也不切开回合。"""
        messages = [_call("a", content="x" * 500), _result("a", content="y" * 500)]

        result = trim_to_budget(messages, max_chars=10, max_messages=100)

        self.assertTrue(result.kept_over_budget)
        self.assertEqual(len(result.messages), 2)
        self.assertTrue(validate_pairing(result.messages).ok)

    def test_empty_input_is_noop(self) -> None:
        result = trim_to_budget([], max_chars=100, max_messages=10)

        self.assertEqual(result.messages, [])
        self.assertFalse(result.kept_over_budget)


class ValidatePairingTests(unittest.TestCase):
    def test_clean_history_passes(self) -> None:
        report = validate_pairing([HumanMessage(content="go"), _call("a"), _result("a")])

        self.assertTrue(report.ok)
        self.assertEqual(report.first_role, "HumanMessage")

    def test_reports_every_illegal_shape(self) -> None:
        messages = [
            _result("orphan"),
            _call("a", "b"),
            _result("a"),
            ToolMessage(content="no id", tool_call_id=""),
        ]

        report = validate_pairing(messages)

        self.assertFalse(report.ok)
        self.assertEqual(report.orphan_result_ids, ["orphan"])
        self.assertEqual(report.missing_result_ids, ["b"])
        self.assertEqual(report.empty_result_count, 1)

    def test_reports_duplicate_ids_across_turns(self) -> None:
        messages = [_call("a"), _result("a"), _call("a"), _result("a")]

        report = validate_pairing(messages)

        self.assertEqual(report.duplicate_result_ids, ["a"])

    def test_first_block_types_recorded_for_multimodal_head(self) -> None:
        head = HumanMessage(content=[{"type": "text", "text": "hi"}, {"type": "image"}])

        report = validate_pairing([head])

        self.assertEqual(report.first_block_types, ["text", "image"])


class RepairPairingTests(unittest.TestCase):
    def test_clean_history_is_returned_untouched(self) -> None:
        messages = [HumanMessage(content="go"), _call("a"), _result("a")]

        repaired, report = repair_pairing(messages)

        self.assertTrue(report.ok)
        self.assertEqual([id(m) for m in repaired], [id(m) for m in messages])

    def test_orphan_dropped_and_missing_padded_without_fabricating_ids(self) -> None:
        messages = [
            _result("gone"),
            HumanMessage(content="go"),
            _call("a", "b"),
            _result("a"),
        ]

        repaired, report = repair_pairing(messages)

        self.assertFalse(report.ok)
        self.assertTrue(validate_pairing(repaired).ok)
        self.assertEqual([type(m) for m in repaired], [HumanMessage, AIMessage, ToolMessage, ToolMessage])
        self.assertEqual(repaired[-1].tool_call_id, "b")
        self.assertEqual(repaired[-1].content, MISSING_TOOL_RESULT_PLACEHOLDER)

    def test_repair_is_idempotent(self) -> None:
        once, _ = repair_pairing([_result("x"), _call("a"), _result("a")])
        twice, report = repair_pairing(once)

        self.assertTrue(report.ok)
        self.assertEqual(len(once), len(twice))


class FlattenToolTurnsTests(unittest.TestCase):
    def test_tool_turn_becomes_plain_assistant_text(self) -> None:
        messages = [
            SystemMessage(content="sys"),
            HumanMessage(content="go"),
            _call("a", content="我来查"),
            _result("a", content="命中 3 处"),
        ]

        out = flatten_tool_turns(messages)

        self.assertEqual([type(m) for m in out], [SystemMessage, HumanMessage, AIMessage])
        self.assertFalse(any(getattr(m, "tool_calls", None) for m in out))
        self.assertIn("我来查", out[-1].content)
        self.assertIn("命中 3 处", out[-1].content)
        self.assertTrue(validate_pairing(out).ok)

    def test_oversized_result_truncated_in_flattened_text(self) -> None:
        out = flatten_tool_turns([_call("a"), _result("a", content="z" * 5_000)])

        self.assertLess(len(out[0].content), 5_000)

    def test_orphan_result_is_dropped(self) -> None:
        out = flatten_tool_turns([HumanMessage(content="go"), _result("gone")])

        self.assertEqual([type(m) for m in out], [HumanMessage])


class ObservabilityTests(unittest.TestCase):
    def test_tool_ids_are_masked_and_capped(self) -> None:
        report = validate_pairing([_result(f"call_{i:020d}") for i in range(9)])
        fields = pairing_log_fields(report)

        self.assertFalse(fields["pairing_ok"])
        self.assertEqual(len(fields["orphan_result_ids"]), 6)
        self.assertIn("more", fields["orphan_result_ids"][-1])
        for masked in fields["orphan_result_ids"][:-1]:
            self.assertNotIn("00000", masked)

    def test_mask_keeps_short_ids_readable(self) -> None:
        self.assertEqual(mask_tool_id("tc-9"), "tc-9")
        self.assertEqual(mask_tool_id(""), "<empty>")
