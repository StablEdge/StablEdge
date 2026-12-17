"""KB 路由端到端回归（upload → tree → search → detail → delete）。

与 `app/kb/test_store.py` 的分工：那边锁数据层与检索算法，这边锁 **wire 契约**
——上传是否只留一条树记录、大小是否是字节数、时间戳是否上到 wire、降级原因
是否出现在响应里、不支持的文件是否变成可读的 envelope error 而不是 500。

路由函数直接 `await` 调用而不经 TestClient，与 `app/test_scope_guard.py` 同风格：
被测对象是路由自身的判断逻辑，不需要 HTTP 层参与。
"""

from __future__ import annotations

import shutil
import tempfile
import unittest
from io import BytesIO

from fastapi import UploadFile

from app.config import config

try:
    import lancedb  # noqa: F401
except ImportError:  # pragma: no cover
    lancedb = None


def _upload_file(name: str, body: bytes) -> UploadFile:
    return UploadFile(file=BytesIO(body), filename=name)


class KbRoutesTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        if lancedb is None:  # pragma: no cover
            self.skipTest("lancedb 未安装")
        from app.api import kb_routes

        self.dir = tempfile.mkdtemp(prefix="kb-routes-")
        self._saved = (
            config.kb_db_path,
            config.kb_chunk_tokens,
            config.kb_chunk_overlap_tokens,
        )
        config.kb_db_path = self.dir
        config.kb_chunk_tokens = 60
        config.kb_chunk_overlap_tokens = 0
        # 模块级 store/search 缓存按 `kb_db_path` 记忆，换目录后必须清掉。
        kb_routes._store = None
        kb_routes._search = None
        kb_routes._store_path = ""
        kb_routes._search_path = ""

    def tearDown(self) -> None:
        from app.api import kb_routes

        (
            config.kb_db_path,
            config.kb_chunk_tokens,
            config.kb_chunk_overlap_tokens,
        ) = self._saved
        kb_routes._store = None
        kb_routes._search = None
        shutil.rmtree(self.dir, ignore_errors=True)

    async def _upload(self, name: str, body: bytes, path: str = "/"):
        from app.api import kb_routes

        return await kb_routes.upload(file=_upload_file(name, body), path=path)

    async def test_upload_then_tree_exposes_size_and_timestamps(self) -> None:
        """列表要能显示大小与时间——这两项此前一个是字符数、一个根本不存在。"""
        from app.api import kb_routes

        body = "第一行中文\nsecond line\n".encode()
        resp = await self._upload("notes.md", body)
        self.assertTrue(resp.success, getattr(resp, "error", None))
        self.assertEqual(resp.data.size, len(body))

        tree = await kb_routes.get_tree()
        self.assertTrue(tree.success)
        entry = next(e for e in tree.data.children if e.path == "/notes.md")
        self.assertEqual(entry.size, len(body), "size 必须是 UTF-8 字节数而非字符数")
        self.assertGreater(entry.created_at, 0)
        self.assertGreater(entry.updated_at, 0)
        self.assertEqual(entry.file_type, ".md")

    async def test_repeated_upload_keeps_one_entry_and_preserves_created_at(self) -> None:
        """同一文件上传两次只能有一条记录，且首次入库时间不被覆盖。

        历史实现每次上传写两条树记录（前后各 `add` 一次），列表出现重复条目。
        """
        from app.api import kb_routes

        first = await self._upload("dup.md", b"original content")
        self.assertTrue(first.success)
        created = (await kb_routes.get_tree()).data.children[0].created_at

        second = await self._upload("dup.md", b"replacement content is longer")
        self.assertTrue(second.success)

        children = (await kb_routes.get_tree()).data.children
        self.assertEqual(len(children), 1)
        self.assertEqual(children[0].created_at, created)
        self.assertGreaterEqual(children[0].updated_at, created)

    async def test_repeated_upload_replaces_chunks_instead_of_appending(self) -> None:
        from app.api import kb_routes

        await self._upload("dup.md", b"alpha alpha alpha")
        await self._upload("dup.md", b"beta")

        detail = await kb_routes.get_file_detail("dup.md")
        self.assertTrue(detail.success)
        self.assertEqual(len(detail.data.chunks), 1)
        self.assertEqual(detail.data.chunks[0].content, "beta")

    async def test_search_returns_hits_and_reports_degradation(self) -> None:
        """检索必须真的有结果，且 hybrid 的降级必须出现在 wire 上。"""
        from app.api import kb_routes

        await self._upload("db.md", b"LanceDB is an embedded vector database\n")

        resp = await kb_routes.search(q="vector database", mode="fulltext")
        self.assertTrue(resp.success, getattr(resp, "error", None))
        self.assertGreater(len(resp.data.hits), 0)
        self.assertEqual(resp.data.mode_used, "fulltext")
        self.assertIsNone(resp.data.degraded_reason)

        hybrid = await kb_routes.search(q="vector database", mode="hybrid")
        self.assertTrue(hybrid.success)
        self.assertEqual(hybrid.data.mode_used, "fulltext")
        self.assertEqual(hybrid.data.degraded_reason, "KB_SEMANTIC_UNAVAILABLE")

    async def test_semantic_search_without_embedding_is_a_typed_error(self) -> None:
        from app.api import kb_routes

        await self._upload("db.md", b"content")
        resp = await kb_routes.search(q="anything", mode="semantic")

        self.assertFalse(resp.success)
        self.assertEqual(resp.code, "KB_SEMANTIC_UNAVAILABLE")
        self.assertFalse(resp.retryable)

    async def test_unknown_search_mode_is_rejected(self) -> None:
        from app.api import kb_routes

        resp = await kb_routes.search(q="x", mode="magic")
        self.assertFalse(resp.success)
        self.assertEqual(resp.code, "KB_SEARCH_MODE_INVALID")

    async def test_unsupported_file_is_rejected_with_a_readable_error(self) -> None:
        """二进制不能"上传成功"变成乱码——这是历史行为最坑的一条。"""
        from app.api import kb_routes

        resp = await self._upload("clip.mp4", b"\x00\x00\x00\x18ftypisom")

        self.assertFalse(resp.success)
        self.assertEqual(resp.code, "KB_UNSUPPORTED_FILE")
        self.assertFalse(resp.retryable)
        self.assertEqual(len((await kb_routes.get_tree()).data.children), 0)

    async def test_gbk_text_is_stored_intact(self) -> None:
        from app.api import kb_routes

        text = "这是一段用GBK编码保存的中文说明"
        resp = await self._upload("cn.txt", text.encode("gb18030"))
        self.assertTrue(resp.success, getattr(resp, "error", None))

        detail = await kb_routes.get_file_detail("cn.txt")
        self.assertTrue(detail.success)
        self.assertIn("GBK编码", detail.data.text)
        self.assertNotIn("\ufffd", detail.data.text)

    async def test_docx_upload_is_indexed_including_table_content(self) -> None:
        """docx 端到端：上传后表格里的文字也必须能被检索到。

        回归用户报告的 `unsupported file type '.docx'`；更早的 `errors="replace"`
        时代同一个文件会"上传成功"但内容全是乱码。
        """
        import io
        import zipfile

        from app.api import kb_routes

        ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
        cells = "".join(f"<w:tc><w:p><w:r><w:t>{v}</w:t></w:r></w:p></w:tc>" for v in ("违约金", "合同总额20%"))
        xml = (
            f"<w:document {ns}><w:body>"
            "<w:p><w:r><w:t>甲方：某某有限公司</w:t></w:r></w:p>"
            f"<w:tbl><w:tr>{cells}</w:tr></w:tbl>"
            "</w:body></w:document>"
        )
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("word/document.xml", xml)

        resp = await self._upload("合同.docx", buffer.getvalue())
        self.assertTrue(resp.success, getattr(resp, "error", None))

        detail = await kb_routes.get_file_detail("合同.docx")
        self.assertIn("某某有限公司", detail.data.text)
        self.assertIn("违约金", detail.data.text)
        self.assertNotIn("\ufffd", detail.data.text)

        hit = await kb_routes.search(q="违约金", mode="fulltext")
        self.assertTrue(hit.success, getattr(hit, "error", None))
        self.assertEqual([h.file_path for h in hit.data.hits], ["/合同.docx"])

    async def test_legacy_doc_upload_is_rejected_with_guidance(self) -> None:
        from app.api import kb_routes

        resp = await self._upload("旧合同.doc", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1 OLE")

        self.assertFalse(resp.success)
        self.assertEqual(resp.code, "KB_UNSUPPORTED_FILE")
        self.assertIn(".docx", resp.error)
        self.assertEqual(len((await kb_routes.get_tree()).data.children), 0)

    async def test_detail_returns_metadata_chunks_and_full_text(self) -> None:
        """详情抽屉的数据源：一次取全元信息 + 分块 + 全文。"""
        from app.api import kb_routes

        text = "\n".join(f"line {i} of the document" for i in range(80))
        await self._upload("long.md", text.encode())

        detail = await kb_routes.get_file_detail("long.md")
        self.assertTrue(detail.success, getattr(detail, "error", None))
        self.assertEqual(detail.data.node.path, "/long.md")
        self.assertGreater(len(detail.data.chunks), 1)
        self.assertEqual(detail.data.text, text, "全文必须能由分块无损拼回")
        self.assertTrue(detail.data.tokenizer)
        self.assertEqual(
            detail.data.node.chunk_count,
            len(detail.data.chunks),
            "树上的 chunk_count 必须与实际分块数一致",
        )

    async def test_detail_for_missing_file_is_not_found(self) -> None:
        from app.api import kb_routes

        resp = await kb_routes.get_file_detail("nope.md")
        self.assertFalse(resp.success)
        self.assertEqual(resp.code, "KB_NODE_NOT_FOUND")

    async def test_token_counts_are_real_tokens(self) -> None:
        """`token_count` 不能再是空格分词的词数。"""
        from app.api import kb_routes

        await self._upload("cn.md", "中文内容没有空格分隔所以词数恒为一".encode())

        detail = await kb_routes.get_file_detail("cn.md")
        self.assertGreater(detail.data.chunks[0].token_count, 5)

    async def test_delete_removes_node_and_chunks(self) -> None:
        from app.api import kb_routes

        await self._upload("gone.md", b"temporary content")
        resp = await kb_routes.delete_node("gone.md")

        self.assertTrue(resp.success)
        self.assertEqual((await kb_routes.get_tree()).data.children, [])
        self.assertEqual(kb_routes._get_store().get_chunks("/gone.md"), [])


if __name__ == "__main__":
    unittest.main()
