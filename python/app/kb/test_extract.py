"""文本抽取回归。

覆盖历史事故：上传路由对所有文件一律
`(await file.read()).decode("utf-8", errors="replace")`——PDF / 图片等二进制
"上传成功"却全是替换字符且参与检索打分，GBK 中文文本整篇变 `�`，两者都**静默**
发生，用户只看到"文件在库里但搜不到内容"。
"""

from __future__ import annotations

import io
import re
import unittest
import zipfile
from pathlib import Path

from app.kb.extract import (
    _KNOWN_UNSUPPORTED,
    DOCX_EXTENSIONS,
    KB_UNSUPPORTED_FILE,
    PDF_EXTENSIONS,
    TEXT_EXTENSIONS,
    KBUnsupportedFileError,
    decode_text,
    extract_docx,
    extract_text,
    looks_binary,
)

_W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'


def _docx(document_xml: str, *, part: str = "word/document.xml") -> bytes:
    """用标准库拼一个最小 docx。

    刻意不用 `python-docx` 造固件：它没登记在 `requirements.txt`，测试固件
    不该依赖一个碰巧装在开发机上的包。真实性由下方单独一条（有 python-docx
    才跑）的用例补足。
    """
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(part, document_xml)
    return buffer.getvalue()


def _paragraphs(*texts: str) -> bytes:
    body = "".join(f"<w:p><w:r><w:t>{t}</w:t></w:r></w:p>" for t in texts)
    return _docx(f"<w:document {_W}><w:body>{body}</w:body></w:document>")


class DecodeTests(unittest.TestCase):
    def test_utf8_roundtrip(self) -> None:
        text = "第一行\nsecond line\n"
        self.assertEqual(decode_text(text.encode("utf-8"), "a.md"), text)

    def test_utf8_bom_is_stripped(self) -> None:
        self.assertEqual(decode_text("hello".encode("utf-8-sig"), "a.md"), "hello")

    def test_gb18030_chinese_is_decoded_not_mangled(self) -> None:
        """Windows 上常见的 GBK 中文文本必须正确解码。

        `errors="replace"` 时代这里会得到一串 `�`，而且没有任何报错。
        """
        text = "这是一段用GBK保存的中文"
        self.assertEqual(decode_text(text.encode("gb18030"), "a.txt"), text)

    def test_binary_is_rejected(self) -> None:
        with self.assertRaises(KBUnsupportedFileError) as cm:
            decode_text(b"PK\x03\x04\x00\x00binary", "a.txt")
        self.assertEqual(cm.exception.code, KB_UNSUPPORTED_FILE)
        self.assertIn("binary", str(cm.exception))

    def test_undecodable_bytes_are_rejected_rather_than_replaced(self) -> None:
        with self.assertRaises(KBUnsupportedFileError):
            decode_text(b"\xc3\x28\xa0\xa1\xf0\x28\x8c\x28", "a.txt")

    def test_looks_binary_only_sniffs_the_head(self) -> None:
        self.assertFalse(looks_binary(b"a" * 9000))
        self.assertTrue(looks_binary(b"a\x00b"))


class ExtractTests(unittest.TestCase):
    def test_empty_file_is_rejected(self) -> None:
        with self.assertRaises(KBUnsupportedFileError):
            extract_text("a.md", b"")

    def test_known_text_extension(self) -> None:
        self.assertEqual(extract_text("notes.md", b"# Title"), "# Title")

    def test_extensionless_file_falls_back_to_sniffing(self) -> None:
        """LICENSE / Dockerfile 之类没有后缀的文本文件不该被一票否决。"""
        self.assertEqual(extract_text("LICENSE", b"MIT License"), "MIT License")

    def test_unsupported_extension_is_rejected_with_the_extension_named(self) -> None:
        with self.assertRaises(KBUnsupportedFileError) as cm:
            extract_text("clip.mp4", b"\x00\x00\x00 ftypisom")
        self.assertIn(".mp4", str(cm.exception))

    def test_corrupt_pdf_is_rejected_not_stored_as_garbage(self) -> None:
        with self.assertRaises(KBUnsupportedFileError) as cm:
            extract_text("broken.pdf", b"%PDF-1.4 not really a pdf")
        self.assertEqual(cm.exception.code, KB_UNSUPPORTED_FILE)

    def test_legacy_office_formats_get_actionable_guidance(self) -> None:
        """`.doc` 不能只回一句"unsupported"——要告诉用户存成 .docx 再上传。"""
        with self.assertRaises(KBUnsupportedFileError) as cm:
            extract_text("合同.doc", b"\xd0\xcf\x11\xe0OLE header")
        self.assertIn(".docx", str(cm.exception))

        with self.assertRaises(KBUnsupportedFileError) as cm:
            extract_text("报表.xlsx", _paragraphs("x"))
        self.assertIn(".csv", str(cm.exception))

    def test_pdf_text_layer_is_extracted(self) -> None:
        # 固件原先用已移除的 AGPL PDF 库现场生成；改用 pypdfium2 生成同样内容的单页 PDF。
        try:
            from app.tools.pdf_testing import make_text_pdf
        except ImportError:  # pragma: no cover - 环境未装 pypdfium2
            self.skipTest("pypdfium2 未安装")

        raw = make_text_pdf([["Hello from a real PDF"]])

        self.assertIn("Hello from a real PDF", extract_text("real.pdf", raw))

    def test_pdf_pages_are_kept_in_order(self) -> None:
        from app.tools.pdf_testing import make_text_pdf

        raw = make_text_pdf([["first page body"], ["second page body"]])

        self.assertEqual(extract_text("multi.pdf", raw), "first page body\n\nsecond page body")

    def test_scanned_pdf_without_text_layer_is_rejected(self) -> None:
        """纯图片 PDF 入库等于空文件——必须明确拒绝，而不是"上传成功但搜不到"。"""
        from app.tools.pdf_testing import make_image_only_pdf

        with self.assertRaises(KBUnsupportedFileError) as cm:
            extract_text("scan.pdf", make_image_only_pdf())
        self.assertIn("no extractable text layer", str(cm.exception))

    def test_pdf_lines_use_lf_not_crlf(self) -> None:
        """pdfium 原生按 CRLF 分行；分块与检索按 LF 切行，不能把 CR 带进库。"""
        from app.tools.pdf_testing import make_text_pdf

        text = extract_text("lines.pdf", make_text_pdf([["line one", "line two"]]))

        self.assertNotIn("\r", text)
        self.assertEqual(text.splitlines(), ["line one", "line two"])


class DocxTests(unittest.TestCase):
    """`.docx` 抽取。

    回归背景：用户上传 `××有限公司.docx` 得到 `unsupported file type '.docx'`。
    在此之前（`errors="replace"` 时代）同一个文件会"上传成功"但内容全是乱码。
    """

    def test_paragraphs_become_lines(self) -> None:
        text = extract_docx(_paragraphs("第一段", "第二段"), "a.docx")
        self.assertEqual(text, "第一段\n第二段")

    def test_table_cells_are_extracted_as_tsv(self) -> None:
        """表格内容必须进正文——这是本实现不用 `python-docx` 的核心理由。

        `Document.paragraphs` 不含表格里的段落，合同 / 报表类文档的关键信息
        常常整块躺在表格里，漏掉就是"入库成功但搜不到"的静默丢内容。
        """
        row = (
            "<w:tr>"
            + "".join(f"<w:tc><w:p><w:r><w:t>{v}</w:t></w:r></w:p></w:tc>" for v in ("服务费", "120000", "含税"))
            + "</w:tr>"
        )
        raw = _docx(f"<w:document {_W}><w:body><w:tbl>{row}</w:tbl></w:body></w:document>")

        self.assertEqual(extract_docx(raw, "a.docx"), "服务费\t120000\t含税")

    def test_multiple_paragraphs_in_one_cell_stay_on_one_row(self) -> None:
        """单元格内的段落用空格分隔，否则一行表格会被拆成多行、列错位。"""
        cell = "<w:tc><w:p><w:r><w:t>上段</w:t></w:r></w:p><w:p><w:r><w:t>下段</w:t></w:r></w:p></w:tc>"
        other = "<w:tc><w:p><w:r><w:t>右列</w:t></w:r></w:p></w:tc>"
        raw = _docx(f"<w:document {_W}><w:body><w:tbl><w:tr>{cell}{other}</w:tr></w:tbl></w:body></w:document>")

        self.assertEqual(extract_docx(raw, "a.docx"), "上段 下段\t右列")

    def test_tabs_and_breaks_are_preserved(self) -> None:
        body = "<w:p><w:r><w:t>左</w:t><w:tab/><w:t>右</w:t><w:br/><w:t>次行</w:t></w:r></w:p>"
        raw = _docx(f"<w:document {_W}><w:body>{body}</w:body></w:document>")

        self.assertEqual(extract_docx(raw, "a.docx"), "左\t右\n次行")

    def test_tracked_deletions_and_field_codes_are_excluded(self) -> None:
        """修订删除的文字与域代码不是当前正文，进库会污染检索。"""
        body = (
            "<w:p><w:r><w:t>保留</w:t></w:r>"
            "<w:r><w:delText>已删除</w:delText></w:r>"
            "<w:r><w:instrText>PAGE \\* MERGEFORMAT</w:instrText></w:r></w:p>"
        )
        raw = _docx(f"<w:document {_W}><w:body>{body}</w:body></w:document>")

        self.assertEqual(extract_docx(raw, "a.docx"), "保留")

    def test_blank_paragraphs_do_not_inflate_the_text(self) -> None:
        """空段落不能变成大量空行——那会把分块预算浪费在空白上。"""
        raw = _paragraphs("首", "", "", "", "尾")
        self.assertEqual(extract_docx(raw, "a.docx"), "首\n\n尾")

    def test_docm_is_treated_as_docx(self) -> None:
        self.assertEqual(extract_text("宏文档.docm", _paragraphs("内容")), "内容")

    def test_non_zip_payload_is_rejected(self) -> None:
        """加密的 docx 实际是 OLE 容器而非 zip，必须落到可读的拒绝原因。"""
        with self.assertRaises(KBUnsupportedFileError) as cm:
            extract_text("locked.docx", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1 OLE")
        self.assertIn("password-protected", str(cm.exception))

    def test_zip_without_document_part_is_rejected(self) -> None:
        raw = _docx("<x/>", part="word/other.xml")
        with self.assertRaises(KBUnsupportedFileError) as cm:
            extract_text("weird.docx", raw)
        self.assertIn("word/document.xml", str(cm.exception))

    def test_corrupt_xml_is_rejected(self) -> None:
        raw = _docx("<w:document><w:body><w:p>")
        with self.assertRaises(KBUnsupportedFileError):
            extract_text("broken.docx", raw)

    def test_image_only_document_is_rejected(self) -> None:
        """没有任何文字的 docx 入库毫无价值，且会让用户误以为内容可检索。"""
        raw = _docx(f"<w:document {_W}><w:body><w:p/></w:body></w:document>")
        with self.assertRaises(KBUnsupportedFileError) as cm:
            extract_text("scan.docx", raw)
        self.assertIn("no extractable text", str(cm.exception))

    def test_real_docx_written_by_python_docx(self) -> None:
        """端到端真实性：用真 Word 写库产出的文件，正文与表格都要拿到。"""
        try:
            import docx
        except ImportError:  # pragma: no cover - 该库不是声明依赖
            self.skipTest("python-docx 未安装（它不是本项目声明依赖，仅用于此真实性验证）")

        document = docx.Document()
        document.add_paragraph("甲方：某某有限公司")
        table = document.add_table(rows=1, cols=2)
        table.cell(0, 0).text = "违约金"
        table.cell(0, 1).text = "合同总额 20%"
        buffer = io.BytesIO()
        document.save(buffer)

        text = extract_text("合同.docx", buffer.getvalue())
        self.assertIn("某某有限公司", text)
        self.assertIn("违约金\t合同总额 20%", text)


class FrontendContractTests(unittest.TestCase):
    """上传入口在选文件时就拦截，前端镜像表不能和这里漂移。"""

    def test_upload_picker_mirrors_supported_and_known_unsupported_extensions(self) -> None:
        frontend_root = Path(__file__).resolve().parents[3]
        frontend = (frontend_root / "src/components/KnowledgeBase/kbUploadTypes.ts").read_text(encoding="utf-8")
        accepted_block, hints_block = frontend.split("KB_CONVERT_HINTS = {", 1)
        accepted = set(re.findall(r'"(\.[a-z0-9]+)"', accepted_block))
        hinted = set(re.findall(r'"(\.[a-z0-9]+)":', hints_block))

        self.assertEqual(accepted, TEXT_EXTENSIONS | PDF_EXTENSIONS | DOCX_EXTENSIONS)
        self.assertEqual(hinted, set(_KNOWN_UNSUPPORTED))


if __name__ == "__main__":
    unittest.main()
