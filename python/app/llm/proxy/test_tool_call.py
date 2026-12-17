"""P7-7/B5 新增：`proxy/tool_call.py` 单点真源覆盖。

之前 tool_call 相关测试散在 `test_serialization.py`（解析 / 合并 / 归一化）
和 `test_stream.py`（流式累加与 finalize），这里把它们统一成对真源模块的
直接测试，避免 wire shape 改动时遗漏。

覆盖矩阵：

- `parse_arguments`：dict 透传 / 合法 JSON / 非法 JSON / 非 dict JSON / 其它类型；
- `merge_args`：左空 / 右空 / 已有非空字段不被覆盖 / 空字段被填；
- `normalize_calls`：重复 ID 合并 / 缺 ID 确定性补 `call_*` / 字符串 args 解析失败 → `{}` /
  匿名 key 按 (idx, name) 退化（同名同空 ID 不会被错误合并）；
- `reshape_history_calls`：空入 / 非 dict 跳过 / 默认值（args 用 `{}` 而非 None）；
- `accumulate_stream_chunk`：首次 idx 初始化 / 后续 id 覆盖 / args 累加 / 空字段不覆盖；
- `finalize_stream_calls`：args 解析成功 / 失败 / 空串 → `{}`；ID 缺失确定性补 `call_*`；
  按 idx 升序输出。
"""

from __future__ import annotations

import unittest

from app.llm.proxy.tool_call import (
    accumulate_stream_chunk,
    finalize_stream_calls,
    merge_args,
    normalize_calls,
    parse_arguments,
    reshape_history_calls,
)
from app.runtime.context import current_agent_iteration, current_thread_id, current_turn_id


class ParseArgumentsTests(unittest.TestCase):
    def test_dict_passthrough(self) -> None:
        args = {"a": 1}
        self.assertIs(parse_arguments(args), args)

    def test_valid_json_string(self) -> None:
        self.assertEqual(parse_arguments('{"a": 1}'), {"a": 1})

    def test_invalid_json_returns_empty_dict(self) -> None:
        self.assertEqual(parse_arguments("not-json"), {})

    def test_non_dict_json_returns_empty_dict(self) -> None:
        self.assertEqual(parse_arguments("[1, 2]"), {})

    def test_other_types_return_empty_dict(self) -> None:
        self.assertEqual(parse_arguments(None), {})
        self.assertEqual(parse_arguments(123), {})


class MergeArgsTests(unittest.TestCase):
    def test_empty_inputs(self) -> None:
        self.assertEqual(merge_args({}, {"a": 1}), {"a": 1})
        self.assertEqual(merge_args({"a": 1}, {}), {"a": 1})

    def test_existing_non_empty_keys_not_overwritten(self) -> None:
        out = merge_args({"a": "old"}, {"a": "new"})
        self.assertEqual(out["a"], "old")

    def test_existing_empty_keys_get_filled(self) -> None:
        out = merge_args({"a": ""}, {"a": "filled"})
        self.assertEqual(out["a"], "filled")


class NormalizeCallsTests(unittest.TestCase):
    def test_duplicate_id_is_merged(self) -> None:
        out = normalize_calls(
            [
                {"id": "x", "name": "fs", "args": {"path": "/a"}},
                {"id": "x", "name": "fs", "args": {"mode": "read"}},
            ]
        )
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["id"], "x")
        self.assertEqual(out[0]["args"], {"path": "/a", "mode": "read"})

    def test_missing_id_is_filled_deterministically(self) -> None:
        thread_token = current_thread_id.set("thread-1")
        turn_token = current_turn_id.set("turn-1")
        try:
            first = normalize_calls([{"id": "", "name": "fs", "args": {}}])
            second = normalize_calls([{"id": "", "name": "fs", "args": {}}])
        finally:
            current_turn_id.reset(turn_token)
            current_thread_id.reset(thread_token)

        self.assertTrue(first[0]["id"].startswith("call_"))
        self.assertEqual(first[0]["id"], second[0]["id"])

    def test_missing_id_is_unique_across_agent_iterations(self) -> None:
        thread_token = current_thread_id.set("thread-1")
        turn_token = current_turn_id.set("turn-1")
        try:
            first_iteration = current_agent_iteration.set(0)
            try:
                first = normalize_calls([{"id": "", "name": "fs", "args": {}}])
            finally:
                current_agent_iteration.reset(first_iteration)
            second_iteration = current_agent_iteration.set(1)
            try:
                second = normalize_calls([{"id": "", "name": "fs", "args": {}}])
            finally:
                current_agent_iteration.reset(second_iteration)
        finally:
            current_turn_id.reset(turn_token)
            current_thread_id.reset(thread_token)

        self.assertNotEqual(first[0]["id"], second[0]["id"])

    def test_string_args_json_failure_yields_empty_args(self) -> None:
        out = normalize_calls([{"id": "x", "name": "fs", "args": "not-json"}])
        self.assertEqual(out[0]["args"], {})

    def test_anonymous_keys_split_by_index(self) -> None:
        out = normalize_calls(
            [
                {"id": "", "name": "fs", "args": {"a": 1}},
                {"id": "", "name": "fs", "args": {"b": 2}},
            ]
        )
        self.assertEqual(len(out), 2)
        self.assertEqual({tuple(o["args"].items()) for o in out}, {(("a", 1),), (("b", 2),)})

    def test_none_input_returns_empty_list(self) -> None:
        self.assertEqual(normalize_calls(None), [])

    def test_non_dict_entries_are_skipped(self) -> None:
        self.assertEqual(normalize_calls(["bad", 42, None]), [])


class ReshapeHistoryCallsTests(unittest.TestCase):
    def test_none_input_returns_empty_list(self) -> None:
        self.assertEqual(reshape_history_calls(None), [])

    def test_keeps_id_name_args(self) -> None:
        out = reshape_history_calls([{"id": "tc1", "name": "fs", "args": {"path": "/a"}}])
        self.assertEqual(out, [{"id": "tc1", "name": "fs", "args": {"path": "/a"}}])

    def test_missing_args_defaults_to_empty_dict(self) -> None:
        out = reshape_history_calls([{"id": "tc1", "name": "fs"}])
        self.assertEqual(out[0]["args"], {})

    def test_none_args_normalised_to_empty_dict(self) -> None:
        out = reshape_history_calls([{"id": "tc1", "name": "fs", "args": None}])
        self.assertEqual(out[0]["args"], {})

    def test_non_dict_entries_skipped(self) -> None:
        out = reshape_history_calls([{"id": "ok", "name": "fs"}, "bad", 42])
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["id"], "ok")


class AccumulateStreamChunkTests(unittest.TestCase):
    def test_first_idx_initialises_entry(self) -> None:
        acc: dict[int, dict] = {}
        accumulate_stream_chunk(acc, 0, "tc1", "fs", '{"path"')
        # 槽位里另有跨片的参数扫描器（补缺失值用），这里只核对对外字段。
        public = {key: acc[0][key] for key in ("id", "name", "args")}
        self.assertEqual(public, {"id": "tc1", "name": "fs", "args": '{"path"'})

    def test_subsequent_args_are_appended(self) -> None:
        acc: dict[int, dict] = {}
        accumulate_stream_chunk(acc, 0, "tc1", "fs", '{"path"')
        accumulate_stream_chunk(acc, 0, "", "", ': "/a"}')
        self.assertEqual(acc[0]["args"], '{"path": "/a"}')

    def test_id_and_name_overwritten_only_when_non_empty(self) -> None:
        acc = {0: {"id": "tc1", "name": "fs", "args": ""}}
        accumulate_stream_chunk(acc, 0, "", "", "")  # 全空 → 不动
        self.assertEqual(acc[0]["id"], "tc1")
        self.assertEqual(acc[0]["name"], "fs")
        accumulate_stream_chunk(acc, 0, "tc2", "shell", "")
        self.assertEqual(acc[0]["id"], "tc2")
        self.assertEqual(acc[0]["name"], "shell")


class FinalizeStreamCallsTests(unittest.TestCase):
    def test_empty_acc_returns_empty_list(self) -> None:
        self.assertEqual(finalize_stream_calls({}), [])

    def test_args_parsed_from_json_string(self) -> None:
        out = finalize_stream_calls({0: {"id": "tc1", "name": "fs", "args": '{"path": "/a"}'}})
        self.assertEqual(out, [{"id": "tc1", "name": "fs", "args": {"path": "/a"}}])

    def test_invalid_args_fallback_to_empty_dict(self) -> None:
        out = finalize_stream_calls({0: {"id": "tc1", "name": "fs", "args": "not-json"}})
        self.assertEqual(out[0]["args"], {})

    def test_empty_args_string_yields_empty_dict(self) -> None:
        out = finalize_stream_calls({0: {"id": "tc1", "name": "fs", "args": ""}})
        self.assertEqual(out[0]["args"], {})

    def test_missing_id_filled_deterministically(self) -> None:
        thread_token = current_thread_id.set("thread-1")
        turn_token = current_turn_id.set("turn-1")
        try:
            first = finalize_stream_calls({0: {"id": "", "name": "fs", "args": ""}})
            second = finalize_stream_calls({0: {"id": "", "name": "fs", "args": ""}})
        finally:
            current_turn_id.reset(turn_token)
            current_thread_id.reset(thread_token)

        self.assertTrue(first[0]["id"].startswith("call_"))
        self.assertEqual(first[0]["id"], second[0]["id"])

    def test_output_sorted_by_idx(self) -> None:
        acc = {
            2: {"id": "b", "name": "fs", "args": ""},
            0: {"id": "a", "name": "fs", "args": ""},
            1: {"id": "c", "name": "fs", "args": ""},
        }
        out = finalize_stream_calls(acc)
        self.assertEqual([o["id"] for o in out], ["a", "c", "b"])


if __name__ == "__main__":
    unittest.main()
