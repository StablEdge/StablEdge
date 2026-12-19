"""许可证门禁：AGPL 许可的 PDF 库（MuPDF 的 Python 绑定及其衍生包）不得回到产品里。

0.4.5 已把它换成 pypdfium2 / pypdf / pdfplumber（BSD / Apache / MIT）。这类依赖最容易
"顺手"回流：复制一段网上的示例代码、在技能文档里写一行 import、在依赖清单里加一行，
都会让安装包重新带上 AGPL 代码。所以这里不只看依赖清单，而是把 sidecar 源码、内置技能
（含脚本与文档）、打包脚本一起扫，命中即失败。

串进门禁：`npm run check:connector-deps`（属于 `check:all`），以及 Python 全量 pytest。
"""

from __future__ import annotations

import re
import unittest
from collections.abc import Iterable
from pathlib import Path

PYTHON_ROOT = Path(__file__).resolve().parent.parent

#: 模块名 `fitz` 与发行包 / 模块名前缀 `pymupdf`（覆盖 pymupdf4llm、pymupdf_layout 等）。
#: 用拼接写出，免得本文件自己命中自己；`fitz` 要求整词，避免误伤 `computeFitZoom` 之类。
_BANNED = re.compile(r"\b" + "fi" + r"tz\b|" + "py" + "mu" + "pdf", re.IGNORECASE)

#: 被扫描的文本类型：源码、技能文档、依赖清单与打包配置。
_SCANNED_SUFFIXES = frozenset({".py", ".md", ".txt", ".toml", ".json", ".yaml", ".yml", ".spec", ".cfg"})

#: 扫描范围（相对 `python/`）：依赖清单、打包脚本与配置、sidecar / 连接器源码（含内置技能）。
_SCAN_FILES = ("requirements.txt", "requirements-build.txt", "build.py", "pdfium_compat_build.py", "pyproject.toml")
_SCAN_DIRS = ("app", "connector_app")
_SKIP_DIRS = frozenset({"__pycache__", ".pytest_cache", ".venv", "venv", "build_venv", "build", "dist"})


def find_banned(lines: Iterable[str]) -> list[tuple[int, str]]:
    """返回命中的 `(1 基行号, 行内容)`。"""
    return [(no, line.strip()) for no, line in enumerate(lines, start=1) if _BANNED.search(line)]


def _scanned_files() -> Iterable[Path]:
    for name in _SCAN_FILES:
        path = PYTHON_ROOT / name
        if path.is_file():
            yield path
    this_file = Path(__file__).resolve()
    for root in _SCAN_DIRS:
        for path in sorted((PYTHON_ROOT / root).rglob("*")):
            if path.resolve() == this_file or not path.is_file() or path.suffix not in _SCANNED_SUFFIXES:
                continue
            if _SKIP_DIRS.intersection(path.relative_to(PYTHON_ROOT).parts):
                continue
            yield path


class PdfLicenseGateTests(unittest.TestCase):
    def test_no_agpl_pdf_library_in_sidecar_sources_skills_or_packaging(self) -> None:
        hits = []
        for path in _scanned_files():
            text = path.read_text(encoding="utf-8", errors="replace")
            for no, line in find_banned(text.splitlines()):
                hits.append(f"{path.relative_to(PYTHON_ROOT).as_posix()}:{no}: {line}")
        self.assertEqual(
            hits, [], "发现 AGPL 许可的 PDF 库引用（改用 pypdfium2 / pypdf / pdfplumber）：\n" + "\n".join(hits)
        )

    def test_scan_covers_requirements_packaging_and_skills(self) -> None:
        scanned = {p.relative_to(PYTHON_ROOT).as_posix() for p in _scanned_files()}
        for expected in (
            "requirements.txt",
            "requirements-build.txt",
            "build.py",
            "app/tools/pdf_tool.py",
            "app/kb/extract.py",
            "app/skills/builtin/pdf/SKILL.md",
            "app/skills/builtin/pdf/scripts/convert_pdf_to_images.py",
        ):
            self.assertIn(expected, scanned)

    def test_pattern_catches_imports_requirements_and_derivatives(self) -> None:
        offending = [
            "import " + "fi" + "tz",
            "    from " + "fi" + "tz import open",
            "Py" + "MuPDF>=1.24",
            "py" + "mupdf4llm==0.0.17",
            "import py" + "mupdf_layout",
            "doc = " + "fi" + "tz.open(path)",
        ]
        self.assertEqual([no for no, _ in find_banned(offending)], list(range(1, len(offending) + 1)))

    def test_pattern_ignores_lookalikes(self) -> None:
        benign = ["computeFitZoom(width)", "import pypdfium2", "from pypdf import PdfReader", "outfitz = 1"]
        self.assertEqual(find_banned(benign), [])


if __name__ == "__main__":
    unittest.main()
