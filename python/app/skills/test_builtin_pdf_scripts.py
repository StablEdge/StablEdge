"""内置 pdf 技能脚本回归：文字提取、页面渲染、表格导出 xlsx。

脚本在宿主沙箱里用内置解释器以独立进程运行，不属于 `app` 包；这里按文件路径
加载模块、直接调用入口函数，固件用 `app.tools.pdf_testing` 现场生成。
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import tempfile
import unittest
from pathlib import Path
from types import ModuleType

from app.tools.pdf_testing import make_image_only_pdf, make_table_pdf, make_text_pdf

_SCRIPTS = Path(__file__).parent / "builtin" / "pdf" / "scripts"
_RENDER_DPI = 144
_POINTS_PER_INCH = 72
_TABLE = [["Name", "Qty"], ["Apple", "3"], ["Pear", ""]]


def _load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(f"pdf_skill_{name}", _SCRIPTS / f"{name}.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PdfSkillScriptTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.dir = Path(self._tmp.name)

    def _write(self, name: str, data: bytes) -> str:
        path = self.dir / name
        path.write_bytes(data)
        return str(path)

    def _quiet(self, fn, *args):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            result = fn(*args)
        return result, out.getvalue()

    def test_extract_text_keeps_pages_and_flags_images(self) -> None:
        module = _load("extract_text")
        path = self._write("t.pdf", make_text_pdf([["page one text", "second line"], ["page two text"]]))
        results, out = self._quiet(module.extract, path, "2")

        self.assertEqual([r["page"] for r in results], [2])
        self.assertEqual(results[0]["text"], "page two text")
        self.assertIn("=== Page 2/2 ===", out)

        results, _ = self._quiet(module.extract, path, "")
        self.assertEqual(results[0]["text"], "page one text\nsecond line")

        scan = self._write("s.pdf", make_image_only_pdf())
        results, _ = self._quiet(module.extract, scan, "")
        self.assertEqual((results[0]["chars"], results[0]["has_images"]), (0, True))

    def test_convert_renders_every_page_at_requested_dpi(self) -> None:
        module = _load("convert_pdf_to_images")
        path = self._write("r.pdf", make_text_pdf([["a"], ["b"]]))
        out_dir = self.dir / "imgs"
        paths, _ = self._quiet(module.convert, path, str(out_dir), _RENDER_DPI)

        self.assertEqual([Path(p).name for p in paths], ["page_1.png", "page_2.png"])
        from PIL import Image

        from app.tools.pdf_testing import PAGE_HEIGHT_PT, PAGE_WIDTH_PT

        scale = _RENDER_DPI / _POINTS_PER_INCH
        with Image.open(paths[0]) as image:
            self.assertEqual(image.size, (round(PAGE_WIDTH_PT * scale), round(PAGE_HEIGHT_PT * scale)))

    def test_extract_tables_writes_one_sheet_per_table_with_header_row(self) -> None:
        try:
            import openpyxl
        except ImportError:  # pragma: no cover - 环境未装 openpyxl
            self.skipTest("openpyxl 未安装")
        module = _load("extract_tables")
        path = self._write("tb.pdf", make_table_pdf(_TABLE))
        output = str(self.dir / "tables.xlsx")
        self._quiet(module.extract, path, output, "")

        workbook = openpyxl.load_workbook(output)
        self.assertEqual(workbook.sheetnames, ["P1_T1"])
        sheet = workbook["P1_T1"]
        rows = [[cell if cell is not None else "" for cell in row] for row in sheet.iter_rows(values_only=True)]
        self.assertEqual(rows, _TABLE)
        self.assertTrue(all(cell.font.bold for cell in sheet[1]))
        self.assertFalse(sheet["A2"].font.bold)

    def test_extract_tables_stdout_branch_is_unchanged(self) -> None:
        module = _load("extract_tables")
        path = self._write("tb.pdf", make_table_pdf(_TABLE))
        _, out = self._quiet(module.extract, path, "", "")

        self.assertIn("=== Page 1, Table 1 ===\nName\tQty\nApple\t3\nPear\t\n", out)


if __name__ == "__main__":
    unittest.main()
