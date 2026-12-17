"""search_cli：权重打分、中文按字 / 词命中、select:cli: 精确取、top_k 与去重。"""

from __future__ import annotations

import unittest

from app.cli.constants import CLI_SEARCH_INVOCATION_WEIGHT, CLI_SEARCH_NAME_WEIGHT, CLI_SEARCH_SUMMARY_WEIGHT
from app.cli.gateway import CliIndexTool
from app.cli.search import search_cli

LARK = CliIndexTool(
    "lark-cli",
    "飞书 / Lark 官方 CLI：消息、文档、日历、表格、多维表格、审批等 | Feishu/Lark official CLI: messages, docs",
    (),
    "lark-cli",
)
GH = CliIndexTool("gh", "GitHub CLI：仓库、PR、Issue", ("GH_TOKEN",), "gh")
SAY = CliIndexTool("say", "牛说话", (), "npx --yes --ignore-scripts cowsay@1.6.0")
TOOLS = [GH, LARK, SAY]


def _names(query: str, top_k: int = 5) -> list[str]:
    return [tool.name for tool in search_cli(TOOLS, query, top_k)]


class CliSearchTests(unittest.TestCase):
    def test_weights_are_named_constants(self) -> None:
        self.assertEqual(
            (CLI_SEARCH_NAME_WEIGHT, CLI_SEARCH_SUMMARY_WEIGHT, CLI_SEARCH_INVOCATION_WEIGHT),
            (3, 1, 1),
        )

    def test_name_hit_outranks_summary_hit(self) -> None:
        # "cli" 命中 lark-cli 的名字（3）+ 用途（1）+ 调用（1）；gh 只命中用途（1）。
        self.assertEqual(_names("cli"), ["lark-cli", "gh"])

    def test_invocation_is_searched(self) -> None:
        self.assertEqual(_names("cowsay"), ["say"])

    def test_chinese_matches_by_word_and_by_char(self) -> None:
        self.assertEqual(_names("飞书"), ["lark-cli"])
        self.assertEqual(_names("飞书消息"), ["lark-cli"])
        self.assertEqual(_names("发飞书"), ["lark-cli"])
        self.assertEqual(_names("多维表格"), ["lark-cli"])
        self.assertEqual(_names("牛"), ["say"])
        self.assertEqual(_names("仓库"), ["gh"])

    def test_case_insensitive_and_multiple_terms_accumulate(self) -> None:
        self.assertEqual(_names("FEISHU"), ["lark-cli"])
        self.assertEqual(_names("github 飞书"), ["gh", "lark-cli"])

    def test_select_cli_prefix_fetches_by_exact_name_in_order(self) -> None:
        self.assertEqual(_names("select:cli:say,cli:gh"), ["say", "gh"])
        self.assertEqual(_names("select:cli:nope"), [])
        # 不带 cli: 前缀的 select 是内置工具的，不取 CLI。
        self.assertEqual(_names("select:gh"), [])

    def test_no_hit_empty_query_and_top_k(self) -> None:
        self.assertEqual(_names("kubernetes"), [])
        self.assertEqual(_names("   "), [])
        self.assertEqual(_names("cli", top_k=1), ["lark-cli"])
        self.assertEqual(_names("cli", top_k=0), [])

    def test_duplicates_keep_the_first(self) -> None:
        dup = CliIndexTool("gh", "飞书", (), "gh")
        self.assertEqual([t.summary for t in search_cli([GH, dup], "gh", 5)], [GH.summary])


if __name__ == "__main__":
    unittest.main()
