"""`pdf_read` 回归：分页 / 页码、profile 字段、扫描件判定、query 模式、截断续读。

0.4.5 把 AGPL 许可的 PDF 库换成 pypdfium2 之前，这个工具没有任何单测；这里按换库前的输出格式
补齐，锁住模型依赖的出参契约（profile 字段名与取值、分页标记、视觉回退指令）。
"""

from __future__ import annotations

import re
import tempfile
import unittest
from pathlib import Path

from app.tools.pdf_backend import normalize_text, open_pdf, page_has_images
from app.tools.pdf_constants import SCANNED_CHARS_PER_PAGE
from app.tools.pdf_testing import make_image_only_pdf, make_text_pdf
from app.tools.pdf_tool import _parse_page_range, pdf_read

_PROFILE_RE = re.compile(
    r"\[profile: chars_per_page=(\d+), has_images=(true|false), "
    r"is_scanned=(true|false), is_garbled=(true|false)\]"
)

#: 每页一行、足够长（> 扫描件阈值）的正文，保证不会被判成 near-empty。
_BODY = "The quick brown fox jumps over the lazy dog near the riverbank"


def _profile(output: str) -> tuple[int, bool, bool, bool]:
    m = _PROFILE_RE.search(output)
    assert m, output
    return int(m.group(1)), m.group(2) == "true", m.group(3) == "true", m.group(4) == "true"


class PdfReadTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)

    def _write(self, name: str, data: bytes) -> str:
        path = Path(self._tmp.name) / name
        path.write_bytes(data)
        return str(path)

    def _read(self, path: str, **kwargs: object) -> str:
        return pdf_read.invoke({"path": path, **kwargs})

    def test_text_pdf_profile_and_page_marker(self) -> None:
        path = self._write("one.pdf", make_text_pdf([[_BODY]]))
        out = self._read(path)

        self.assertTrue(out.startswith("PDF: one.pdf (1 pages)\n"))
        self.assertEqual(_profile(out), (len(_BODY), False, False, False))
        self.assertIn(f"=== Page 1/1 ===\n{_BODY}", out)
        self.assertNotIn("TEXT UNUSABLE", out)

    def test_multi_page_keeps_order_and_page_numbers(self) -> None:
        pages = [[f"{_BODY} {n}"] for n in range(1, 4)]
        path = self._write("multi.pdf", make_text_pdf(pages))
        out = self._read(path)

        positions = [out.index(f"=== Page {n}/3 ===\n{_BODY} {n}") for n in range(1, 4)]
        self.assertEqual(positions, sorted(positions))

    def test_page_range_selects_only_requested_pages(self) -> None:
        pages = [[f"{_BODY} {n}"] for n in range(1, 5)]
        path = self._write("range.pdf", make_text_pdf(pages))
        out = self._read(path, pages="2,4")

        self.assertIn("=== Page 2/4 ===", out)
        self.assertIn("=== Page 4/4 ===", out)
        self.assertNotIn("=== Page 1/4 ===", out)
        self.assertNotIn("=== Page 3/4 ===", out)

    def test_multiline_text_uses_lf(self) -> None:
        path = self._write("lines.pdf", make_text_pdf([[_BODY, "second line here"]]))
        out = self._read(path)

        self.assertNotIn("\r", out)
        self.assertIn(f"{_BODY}\nsecond line here", out)

    def test_image_only_pdf_is_scanned_with_visual_fallback(self) -> None:
        path = self._write("scan.pdf", make_image_only_pdf(2))
        out = self._read(path)

        self.assertEqual(_profile(out), (0, True, True, False))
        self.assertIn("TEXT UNUSABLE (scanned)", out)
        self.assertIn("pypdfium2.PdfDocument(", out)
        self.assertIn(".render(scale=150/72)", out)

    def test_near_empty_text_is_scanned(self) -> None:
        path = self._write("tiny.pdf", make_text_pdf([["x" * (SCANNED_CHARS_PER_PAGE - 1)]]))
        _, _, is_scanned, _ = _profile(self._read(path))
        self.assertTrue(is_scanned)

    def test_query_returns_page_and_line_context(self) -> None:
        pages = [[_BODY, "alpha"], [_BODY, "needle in page two"]]
        path = self._write("q.pdf", make_text_pdf(pages))
        out = self._read(path, query="NEEDLE")

        self.assertIn("Search: 'NEEDLE' → 1 match", out)
        self.assertIn("[Page 2, Line 2]", out)
        self.assertIn("needle in page two", out)

    def test_query_on_scanned_pdf_is_refused(self) -> None:
        path = self._write("scanq.pdf", make_image_only_pdf())
        self.assertIn("TEXT UNUSABLE — cannot search", self._read(path, query="x"))

    def test_max_chars_truncates_at_page_boundary_with_continue_hint(self) -> None:
        pages = [[f"{_BODY} {n}"] for n in range(1, 4)]
        path = self._write("long.pdf", make_text_pdf(pages))
        out = self._read(path, max_chars=len(_BODY) + 5)

        self.assertIn("=== Page 1/3 ===", out)
        self.assertNotIn("=== Page 2/3 ===", out)
        self.assertIn('2 pages remaining, use pages="2-3" to continue', out)

    def test_corrupt_and_missing_files(self) -> None:
        bad = self._write("bad.pdf", b"%PDF-1.4 not really a pdf")
        self.assertTrue(self._read(bad).startswith("Error opening PDF:"))
        self.assertTrue(self._read(str(Path(self._tmp.name) / "nope.pdf")).startswith("PDF not found"))
        txt = self._write("a.txt", b"hello")
        self.assertTrue(self._read(txt).startswith("File does not appear to be a PDF"))

    def test_out_of_range_pages_are_reported(self) -> None:
        path = self._write("r.pdf", make_text_pdf([[_BODY]]))
        self.assertIn("No valid pages in range '5'", self._read(path, pages="5"))


class BackendTests(unittest.TestCase):
    def test_has_images_detects_bitmap(self) -> None:
        with open_pdf(make_image_only_pdf()) as doc:
            self.assertTrue(page_has_images(doc[0]))
        with open_pdf(make_text_pdf([[_BODY]])) as doc:
            self.assertFalse(page_has_images(doc[0]))

    def test_normalize_text_matches_previous_backend_shape(self) -> None:
        """CRLF、断行连字符标记 U+0002、词间制表符都要还原，否则 query 按词组搜不到。"""
        raw = "prior\x02year\tquarter\r\nnext\rline"
        self.assertEqual(normalize_text(raw), "prior-year quarter\nnext\nline")

    def test_parse_page_range(self) -> None:
        self.assertEqual(_parse_page_range("", 3), [0, 1, 2])
        self.assertEqual(_parse_page_range("3-1", 5), [])
        self.assertEqual(_parse_page_range("1-2, 2, 9", 3), [0, 1])


if __name__ == "__main__":
    unittest.main()
