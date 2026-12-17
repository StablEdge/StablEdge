"""确认卡的工具定义变化 ``changed_diff``：字段白名单、清洗、截断与容错。"""

from __future__ import annotations

import unittest

from app.mcp.approval_diff import changed_diff
from app.mcp.constants import MCP_SCHEMA_MAX_BYTES

_SCHEMA = {"type": "object", "properties": {"path": {"type": "string"}}}


def _def(description: str, **extra: object) -> dict[str, object]:
    return {
        "name": "read_file",
        "title": None,
        "description": description,
        "input_schema": _SCHEMA,
        "output_schema": None,
        "annotations": {"readOnlyHint": True},
        "meta": {"secret": "x"},
        **extra,
    }


class ChangedDiffTests(unittest.TestCase):
    def test_keeps_the_five_definition_fields_on_both_sides(self) -> None:
        diff = changed_diff({"previous": _def("old"), "current": _def("new")})
        assert diff is not None
        self.assertEqual(set(diff), {"previous", "current"})
        self.assertEqual(set(diff["current"]), {"title", "description", "input_schema", "output_schema", "annotations"})
        self.assertEqual((diff["previous"]["description"], diff["current"]["description"]), ("old", "new"))
        self.assertEqual(diff["current"]["input_schema"], _SCHEMA)
        self.assertEqual(diff["current"]["annotations"], {"readOnlyHint": True})
        self.assertIsNone(diff["current"]["title"])

    def test_text_is_cleaned(self) -> None:
        diff = changed_diff({"previous": None, "current": _def("a\u200bb\x07c", title="T\u202e  x")})
        assert diff is not None
        self.assertIsNone(diff["previous"])
        self.assertEqual(diff["current"]["description"], "abc")
        self.assertEqual(diff["current"]["title"], "T x")

    def test_huge_schema_keeps_only_top_level_names(self) -> None:
        big = {"type": "object", "properties": {"a": {"description": "x" * 2000}, "b": {"enum": ["y" * 2000] * 5}}}
        diff = changed_diff({"previous": _def("o"), "current": _def("n", input_schema=big)})
        assert diff is not None
        self.assertEqual(diff["current"]["input_schema"], {"properties": {"a": {}, "b": {}}})
        self.assertGreater(len(str(big)), MCP_SCHEMA_MAX_BYTES)

    def test_missing_or_malformed_is_none(self) -> None:
        self.assertIsNone(changed_diff(None))
        self.assertIsNone(changed_diff("x"))
        self.assertIsNone(changed_diff({"previous": _def("o")}))
        self.assertIsNone(changed_diff({"previous": _def("o"), "current": [1]}))


if __name__ == "__main__":
    unittest.main()
