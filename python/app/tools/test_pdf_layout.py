"""`pdf_read` 版面增强回归：横线表格 → Markdown 表、上下标 `^` / `_`、各条回退路径。

固件用 `pdf_testing.make_layout_pdf` 现场生成，形态仿《Attention Is All You Need》Table 2：两行表头
（BLEU / Training Cost 各跨两列，由 \\cmidrule 标明跨度）、只有部分列有值的行（ByteNet 只有 EN-DE）、
`1.0 · 10^20` 这样的上标。修复前这三处分别表现为空单元格消失、上标压平成 `1020`、表头与数据错位。
"""

from __future__ import annotations

import re
import tempfile
import unittest
from collections.abc import Sequence
from pathlib import Path
from unittest import mock

from app.tools.pdf_backend import open_pdf, page_text, page_texts
from app.tools.pdf_columns import ColumnLayout, split_across
from app.tools.pdf_layout import LayoutBudget
from app.tools.pdf_search import match_context
from app.tools.pdf_testing import Rule, Run, TextBlock, make_layout_pdf, make_table_pdf
from app.tools.pdf_tool import pdf_read

_BODY_PT = 10.0
_SCRIPT_PT = 7.0
_SUP_PT = 3.5
_SUB_PT = -2.0
_COLUMNS_X = (80.0, 210.0, 260.0, 310.0, 400.0)
_TABLE_X = (72.0, 472.0)
_ROW_STEP_PT = 14.0

#: 作者行的脚注标记保持原样（pdfium 在抬高的 `*` 之后换行，这是旧输出就有的行为）。
_AUTHOR = "Ashish Vaswani*"
_CAPTION = "Table 2: BLEU scores and training cost of each model."
_AFTER = "The gas is H_2 and the area is x^{2}y in total."
_FOOTNOTE = "1Footnote text set in small type."
_HEADER = "| Model | BLEU EN-DE | BLEU EN-FR | Training Cost (FLOPs) EN-DE | Training Cost (FLOPs) EN-FR |"
_SEPARATOR = "| --- | --- | --- | --- | --- |"
_BYTENET = "| ByteNet [18] | 23.75 | | | |"
_DEEP_ATT = "| Deep-Att + PosUnk [39] | | 39.2 | | 1.0 · 10^20 |"
_GNMT = "| GNMT + RL [38] | 24.6 | 39.92 | 2.3 · 10^19 | 1.4 · 10^20 |"
_MOE = "| MoE [32] | 26.03 | 40.56 | 2.0 · 10^19 | 1.2 · 10^20 |"


def _t(text: str, size: float = _BODY_PT, rise: float = 0.0) -> Run:
    return (text, size, rise)


def _power(mantissa: str, exponent: str) -> list[Run]:
    return [_t(f"{mantissa} · 10"), _t(exponent, _SCRIPT_PT, _SUP_PT)]


def _row(y: float, cells: Sequence[Sequence[Run] | str | None]) -> list[TextBlock]:
    blocks: list[TextBlock] = []
    for x, cell in zip(_COLUMNS_X, cells, strict=True):
        if cell:
            blocks.append((x, y, [_t(cell)] if isinstance(cell, str) else cell))
    return blocks


_DATA_ROWS: list[list[Sequence[Run] | str | None]] = [
    ["ByteNet [18]", "23.75", None, None, None],
    ["Deep-Att + PosUnk [39]", None, "39.2", None, _power("1.0", "20")],
    ["GNMT + RL [38]", "24.6", "39.92", _power("2.3", "19"), _power("1.4", "20")],
    ["ConvS2S [9]", "25.16", "40.46", _power("9.6", "18"), _power("1.5", "20")],
    ["MoE [32]", "26.03", "40.56", _power("2.0", "19"), _power("1.2", "20")],
]


def _results_page(extra_header_rows: int = 0, page_count: int = 1) -> bytes:
    """仿 Table 2 的一页：作者行、caption、三线表、表后正文、页脚脚注。"""
    top = 704.0
    header_y = 690.0
    blocks: list[TextBlock] = [
        (72.0, 740.0, [_t("Ashish Vaswani"), _t("*", _SCRIPT_PT, _SUP_PT), _t(" Google Brain")]),
        (72.0, 720.0, [_t(_CAPTION)]),
        (80.0, header_y, [_t("Model")]),
        (220.0, header_y, [_t("BLEU")]),
        (325.0, header_y, [_t("Training Cost (FLOPs)")]),
        *_row(header_y - 16, [None, "EN-DE", "EN-FR", "EN-DE", "EN-FR"]),
    ]
    # 表头带塞进更多行（模拟把正文误当表头的情形），用来验证超过行数上限时整张表回退纯文本
    for extra in range(extra_header_rows):
        blocks.extend(_row(header_y - 30 - extra * _ROW_STEP_PT, ["note", "a", "b", "c", "d"]))
    midrule = header_y - 22 - extra_header_rows * _ROW_STEP_PT
    for pos, cells in enumerate(_DATA_ROWS):
        blocks.extend(_row(midrule - 12 - pos * _ROW_STEP_PT, cells))
    bottom = midrule - 12 - len(_DATA_ROWS) * _ROW_STEP_PT + 4
    blocks.append(
        (
            72.0,
            bottom - 22,
            [
                _t("The gas is H"),
                _t("2", _SCRIPT_PT, _SUB_PT),
                _t(" and the area is x"),
                _t("2", _SCRIPT_PT, _SUP_PT),
                _t("y in total."),
            ],
        )
    )
    blocks.append((72.0, 100.0, [_t("1", 6.0, _SUP_PT), _t("Footnote text set in small type.", 8.0)]))
    left, right = _TABLE_X
    rules: list[Rule] = [(left, right, top), (205.0, 290.0, header_y - 4), (305.0, 470.0, header_y - 4)]
    rules += [(left, right, midrule), (left, right, bottom)]
    return make_layout_pdf(blocks, rules, page_count)


class LayoutReadTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)

    def _path(self, data: bytes) -> str:
        path = Path(self._tmp.name) / "results.pdf"
        path.write_bytes(data)
        return str(path)

    def _read(self, data: bytes, **kwargs: object) -> str:
        return pdf_read.invoke({"path": self._path(data), **kwargs})

    def test_table_becomes_markdown_with_empty_cells_and_merged_header(self) -> None:
        lines = self._read(_results_page()).split("\n")
        start = lines.index(_HEADER)
        self.assertEqual(lines[start + 1 : start + 4], [_SEPARATOR, _BYTENET, _DEEP_ATT])
        self.assertEqual(lines[start + 4], _GNMT)
        self.assertEqual(lines[start + 6], _MOE)

    def test_superscript_is_not_flattened(self) -> None:
        out = self._read(_results_page())
        self.assertIn("1.0 · 10^20", out)
        self.assertNotIn("1020", out)

    def test_body_sub_and_superscripts(self) -> None:
        self.assertIn(_AFTER, self._read(_results_page()).split("\n"))

    def test_footnote_marks_and_footnote_numbers_untouched(self) -> None:
        lines = self._read(_results_page()).split("\n")
        self.assertIn(_AUTHOR, lines)
        self.assertIn(_FOOTNOTE, lines)
        self.assertFalse(any("^*" in line or line.startswith("^") for line in lines))

    def test_table_keeps_reading_order_without_duplicates(self) -> None:
        out = self._read(_results_page())
        order = [out.index(text) for text in (_AUTHOR, _CAPTION, _HEADER, _MOE, _AFTER, _FOOTNOTE)]
        self.assertEqual(order, sorted(order))
        expected_counts = {"ByteNet": 1, "23.75": 1, "39.92": 1, "BLEU EN-FR": 1, "Training Cost": 2}
        self.assertEqual({text: out.count(text) for text in expected_counts}, expected_counts)
        self.assertNotIn("EN-DE EN-FR", out)

    def test_profile_matches_plain_text(self) -> None:
        data = _results_page()
        with mock.patch("app.tools.pdf_layout.LAYOUT_DOC_TIME_BUDGET_S", 0.0):
            plain = self._read(data)
        profile = re.compile(r"\[profile: [^\]]*\]")
        self.assertEqual(profile.search(self._read(data)).group(), profile.search(plain).group())

    def test_over_cap_page_falls_back_to_plain_output(self) -> None:
        data = _results_page()
        with open_pdf(data) as doc:
            old = page_text(doc[0]).strip()
        with mock.patch("app.tools.pdf_layout.LAYOUT_PAGE_MAX_CHARS", 10):
            out = self._read(data)
        self.assertTrue(out.endswith(old), out)
        self.assertIn("1.0 · 1020", out)
        self.assertNotIn(_SEPARATOR, out)

    def test_exhausted_time_budget_falls_back_to_plain_output(self) -> None:
        with mock.patch("app.tools.pdf_layout.LAYOUT_DOC_TIME_BUDGET_S", 0.0):
            out = self._read(_results_page())
        self.assertNotIn(_SEPARATOR, out)
        self.assertIn("ByteNet [18] 23.75", out)

    def test_too_many_header_rows_falls_back_without_losing_text(self) -> None:
        out = self._read(_results_page(extra_header_rows=2))
        self.assertNotIn(_SEPARATOR, out)
        self.assertIn("1.0 · 10^20", out)
        self.assertIn("ByteNet [18] 23.75", out)

    def test_query_hit_on_table_row_includes_header(self) -> None:
        out = self._read(_results_page(), query="MoE [32]")
        self.assertIn("Search: 'MoE [32]' → 1 match", out)
        snippet = out.split("\n\n", 1)[1].split("\n")
        self.assertRegex(snippet[0], r"^\[Page 1, Line \d+\]$")
        self.assertEqual(snippet[1:3], [_HEADER, _SEPARATOR])
        self.assertIn(_MOE, snippet)
        self.assertNotIn(_BYTENET, snippet)

    def test_query_still_matches_cell_text(self) -> None:
        out = self._read(_results_page(), query="39.92")
        self.assertIn("→ 1 match", out)
        self.assertIn(_GNMT, out)

    def test_max_chars_counts_output_and_stops_at_page_boundary(self) -> None:
        data = _results_page(page_count=2)
        full = self._read(data)
        first = full.split("=== Page 1/2 ===\n", 1)[1].split("\n\n=== Page 2/2 ===", 1)[0]
        out = self._read(data, max_chars=len(first) + 5)
        self.assertIn(_HEADER, out)
        self.assertNotIn("=== Page 2/2 ===", out)
        self.assertIn(f'[truncated at ~{len(first)} chars — 1 pages remaining, use pages="2-2"', out)
        self.assertIn(_HEADER, self._read(data, max_chars=10))


class HelperTests(unittest.TestCase):
    def test_ruled_grid_table_becomes_markdown(self) -> None:
        data = make_table_pdf([["Name", "Qty", "Price"], ["Apple", "", "1.50"], ["Pear", "7", "2.25"]])
        with open_pdf(data) as doc:
            _, rich = page_texts(doc[0], LayoutBudget())
        expected = ["| Name | Qty | Price |", "| --- | --- | --- |", "| Apple | | 1.50 |", "| Pear | 7 | 2.25 |"]
        self.assertEqual(rich.strip().split("\n"), expected)

    def test_match_context_without_table_is_plain_window(self) -> None:
        lines = [f"line {n}" for n in range(10)]
        self.assertEqual(match_context(lines, 5), "\n".join(lines[2:9]))

    def test_match_context_needs_separator_row(self) -> None:
        lines = ["| a |", "| b |", "x", "x", "x", "x", "| c |"]
        self.assertEqual(match_context(lines, 6), "\n".join(lines[3:7]))

    def test_split_never_cuts_inside_a_word(self) -> None:
        layout = ColumnLayout(cores=[(0.0, 10.0), (10.5, 20.0)], anchors=[(0.0, 9.0), (11.0, 20.0)], placed=[])
        chars = [(float(x), float(x + 1)) for x in range(20)]
        self.assertIsNone(split_across(chars, layout, min_gap=0.5))
        spaced = [*chars[:10], *[(a + 1.0, b + 1.0) for a, b in chars[10:]]]
        self.assertEqual([col for col, _ in split_across(spaced, layout, min_gap=0.5) or []], [0, 1])


if __name__ == "__main__":
    unittest.main()
