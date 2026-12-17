"""MCP 规范名与无人值守白名单（设计 §12.2、§10.6）。"""

from __future__ import annotations

import unittest

from app.mcp.allowlist import matches_mcp_allowlist, mcp_allowlist_match
from app.mcp.constants import ALLOWLIST_MATCH_SERVER, ALLOWLIST_MATCH_TOOL, MCP_TOOL_NAME_MAX_CHARS
from app.mcp.naming import is_mcp_tool_name, mcp_tool_name, parse_allow_rule, parse_mcp_tool_name


class NamingTests(unittest.TestCase):
    def test_parse_splits_on_the_first_separator(self) -> None:
        parsed = parse_mcp_tool_name("mcp__github__create__issue")
        self.assertIsNotNone(parsed)
        assert parsed is not None
        self.assertEqual((parsed.server, parsed.tool), ("github", "create__issue"))

    def test_round_trip(self) -> None:
        self.assertEqual(mcp_tool_name("fs", "read"), "mcp__fs__read")
        self.assertTrue(is_mcp_tool_name("mcp__fs__read"))

    def test_rejects_malformed_names(self) -> None:
        for name in ("mcp__", "mcp__fs", "mcp__fs__", "mcp____x", "fs__read", "text_file", 3, None):
            self.assertFalse(is_mcp_tool_name(name), name)
        self.assertFalse(is_mcp_tool_name("mcp__s__" + "x" * MCP_TOOL_NAME_MAX_CHARS))

    def test_allow_rule_requires_an_anchored_server(self) -> None:
        self.assertEqual(parse_allow_rule("mcp:github/create_issue"), ("github", "create_issue"))
        rule = parse_allow_rule("mcp:github/*")
        assert rule is not None
        self.assertTrue(rule.is_server_wide)
        for bad in ("mcp:*", "mcp:*/x", "mcp:gi*/x", "mcp:github/cre*", "mcp:github", "mcp:/x", "github/x"):
            self.assertIsNone(parse_allow_rule(bad), bad)


class AllowlistTests(unittest.TestCase):
    def test_tool_level_beats_server_level(self) -> None:
        allowed = ["mcp:github/*", "mcp:github/create_issue"]
        self.assertEqual(mcp_allowlist_match("mcp__github__create_issue", allowed), ALLOWLIST_MATCH_TOOL)
        self.assertEqual(mcp_allowlist_match("mcp__github__list", allowed), ALLOWLIST_MATCH_SERVER)

    def test_internal_spelling_is_accepted(self) -> None:
        self.assertEqual(mcp_allowlist_match("mcp__fs__read", ["mcp__fs__read"]), ALLOWLIST_MATCH_TOOL)
        self.assertEqual(mcp_allowlist_match("mcp__fs__read", ["mcp__fs__*"]), ALLOWLIST_MATCH_SERVER)

    def test_unanchored_or_other_server_rules_do_not_match(self) -> None:
        for allowed in (["mcp:*"], ["mcp__*"], ["mcp:other/*"], ["mcp:fs/write"], ["text_file"], [], None):
            self.assertFalse(matches_mcp_allowlist("mcp__fs__read", allowed), allowed)

    def test_non_mcp_tools_never_match(self) -> None:
        self.assertEqual(mcp_allowlist_match("text_file", ["mcp:fs/*", "text_file"]), "")


if __name__ == "__main__":
    unittest.main()
