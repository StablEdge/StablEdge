"""参数不合法的调用变成该工具的错误结果（2026-10-26 空字符串参数丢失死循环 §5 第 2 项）。"""

from __future__ import annotations

import json
import re
import unittest

from app.agent.nodes.tool_execution import gate_tool_calls
from app.agent.services.invalid_tool_args import (
    invalid_tool_args,
    reject_invalid_tool_args,
    restore_invalid_tool_calls,
)
from app.agent.services.invalid_tool_args_examples import GENERIC_JSON_HINT, INVALID_ARGS_EXAMPLES
from app.llm.proxy.tool_call_guard import INVALID_TOOL_ARGS_KWARG
from app.primitives.messages import AIMessage
from app.tools.memory_inputs import MemoryInput
from app.tools.shell_schema import TerminalInput
from app.tools.text_file_schema import TEXT_FILE_REQUEST

_ENTRY = {
    "index": 0,
    "id": "call_bad",
    "name": "text_file",
    "error": "Expecting ',' delimiter (line 1 column 38)",
    "tail": '"path": "a.txt" "old_text": "x"}',
}


def _message(**kwargs: object) -> AIMessage:
    return AIMessage(content="", additional_kwargs={INVALID_TOOL_ARGS_KWARG: [dict(_ENTRY)]}, **kwargs)


class RestoreInvalidToolCallsTests(unittest.TestCase):
    def test_salvaged_call_keeps_place_with_empty_args(self) -> None:
        resp = _message(
            tool_calls=[
                {"name": "text_file", "args": {"action": "modify"}, "id": "call_bad"},
                {"name": "text_file", "args": {"action": "read", "path": "b"}, "id": "call_ok"},
            ]
        )
        restore_invalid_tool_calls(resp)
        self.assertEqual([call["id"] for call in resp.tool_calls], ["call_bad", "call_ok"])
        self.assertEqual(resp.tool_calls[0]["args"], {})
        self.assertEqual(resp.tool_calls[1]["args"], {"action": "read", "path": "b"})

    def test_call_moved_out_of_invalid_tool_calls(self) -> None:
        resp = _message(
            invalid_tool_calls=[
                {"name": "text_file", "args": "{bad", "id": "call_bad", "error": None, "type": "invalid_tool_call"}
            ]
        )
        restore_invalid_tool_calls(resp)
        self.assertEqual([call["id"] for call in resp.tool_calls], ["call_bad"])
        self.assertEqual(resp.invalid_tool_calls, [])

    def test_call_missing_everywhere_is_added(self) -> None:
        resp = _message()
        restore_invalid_tool_calls(resp)
        self.assertEqual(resp.tool_calls[0]["name"], "text_file")
        self.assertEqual(resp.tool_calls[0]["id"], "call_bad")

    def test_message_without_marker_untouched(self) -> None:
        resp = AIMessage(content="", tool_calls=[{"name": "t", "args": {"a": 1}, "id": "x"}])
        restore_invalid_tool_calls(resp)
        self.assertEqual(resp.tool_calls[0]["args"], {"a": 1})
        self.assertEqual(invalid_tool_args(resp), {})


def _rejected_content(tool_name: str) -> str:
    entry = {**_ENTRY, "name": tool_name}
    message = AIMessage(content="", additional_kwargs={INVALID_TOOL_ARGS_KWARG: [entry]})
    _, rejected = reject_invalid_tool_args(
        [{"name": tool_name, "args": {}, "id": "call_bad"}], invalid_tool_args(message)
    )
    return str(rejected[0][0].content)


def _example_calls(tool_name: str) -> list[dict]:
    return [json.loads(raw) for raw in re.findall(r"\{.*?\}(?=[（\n]|$)", "\n".join(INVALID_ARGS_EXAMPLES[tool_name]))]


class InvalidArgsExamplesTests(unittest.TestCase):
    def test_common_tools_get_their_correct_usage(self) -> None:
        memory = _rejected_content("memory")
        self.assertIn('"expected_revision": 3', memory)
        self.assertIn("scope 只能是 user / project / thread", memory)
        terminal = _rejected_content("terminal")
        self.assertIn('"action_name": "查看改动"', terminal)
        self.assertIn("execute / write 必须带 action_name", terminal)
        self.assertNotIn("kill", terminal)
        text_file = _rejected_content("text_file")
        self.assertIn('"delete_text": "要删除的原文"', text_file)
        for content in (memory, terminal, text_file):
            self.assertIn(GENERIC_JSON_HINT, content)
            self.assertIn("正确写法示例", content)

    def test_unregistered_tool_gets_only_the_generic_hint(self) -> None:
        content = _rejected_content("browser_open")
        self.assertTrue(content.endswith(GENERIC_JSON_HINT))
        self.assertNotIn("正确写法示例", content)

    def test_every_example_is_a_call_the_tool_schema_accepts(self) -> None:
        validators = {
            "memory": MemoryInput.model_validate,
            "terminal": TerminalInput.model_validate,
            "text_file": TEXT_FILE_REQUEST.validate_python,
        }
        for tool_name, validate in validators.items():
            calls = _example_calls(tool_name)
            self.assertTrue(calls, tool_name)
            for call in calls:
                validate(call)


class RejectInvalidToolArgsTests(unittest.TestCase):
    def test_rejected_with_real_parse_error_and_hint(self) -> None:
        calls = [{"name": "text_file", "args": {}, "id": "call_bad"}, {"name": "x", "args": {}, "id": "call_ok"}]
        allowed, rejected = reject_invalid_tool_args(calls, invalid_tool_args(_message()))
        self.assertEqual([call["id"] for call in allowed], ["call_ok"])
        message, result = rejected[0]
        self.assertEqual(message.tool_call_id, "call_bad")
        self.assertIn("Expecting ',' delimiter", message.content)
        self.assertIn(_ENTRY["tail"], message.content)
        self.assertIn("delete_text", message.content)
        self.assertFalse(result["success"])
        self.assertNotIn("error_code", result)

    def test_gate_tool_calls_rejects_by_source_message(self) -> None:
        calls = [{"name": "text_file", "args": {}, "id": "call_bad"}]
        allowed, rejected = gate_tool_calls(calls, max_subagent=1, source_message=_message())
        self.assertEqual(allowed, [])
        self.assertEqual(rejected[0][0].tool_call_id, "call_bad")


if __name__ == "__main__":
    unittest.main()
