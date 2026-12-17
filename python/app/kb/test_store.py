"""数据层 + 检索回归。

集中回归三个已发生的事故：

1. **重复树记录**：`add_tree_node` 是纯 append，而上传路由前后各调一次，于是
   每上传一个文件在 `tree_nodes` 里留两条同 path 的记录（一条 `chunk_count=0`），
   重复上传继续叠加，UI 列表出现重复条目。
2. **检索恒空**：从来没建过 FTS 索引、也没有向量列，`query_type="fts"` /
   `"vector"` 必然抛异常，又被 `except Exception: results = []` 静默吞掉，
   三种检索模式全是装饰品。
3. **谓词字符串拼接**：`f'path = "{path}"'` 遇到文件名里的引号就把谓词拼坏。
"""

from __future__ import annotations

import asyncio
import shutil
import tempfile
import time
import unittest

try:
    import lancedb  # noqa: F401
    import pyarrow as pa
except ImportError:  # pragma: no cover - 环境未装 KB 后端
    lancedb = None

from app.kb.chunker import chunk_text
from app.kb.models import TreeNode


def _skip_without_backend() -> None:
    if lancedb is None:  # pragma: no cover
        raise unittest.SkipTest("lancedb 未安装，跳过 KB 数据层测试")


def _node(path: str, *, chunk_count: int = 0, size: int = 0, **kw) -> TreeNode:
    return TreeNode(
        path=path,
        name=path.rsplit("/", 1)[-1],
        is_dir=False,
        parent_path="/",
        depth=path.count("/"),
        file_type=".md",
        size=size,
        chunk_count=chunk_count,
        **kw,
    )


class StoreTestBase(unittest.TestCase):
    def setUp(self) -> None:
        _skip_without_backend()
        from app.kb.store import KnowledgeStore

        self.dir = tempfile.mkdtemp(prefix="kb-test-")
        self.store = KnowledgeStore(self.dir)

    def tearDown(self) -> None:
        shutil.rmtree(self.dir, ignore_errors=True)


class SchemaTests(StoreTestBase):
    def test_tables_start_empty_without_sentinel_rows(self) -> None:
        """建表不再靠"插一行假数据教 LanceDB 推断 schema"。

        哨兵行会漏进 `get_tree()` 结果（历史上靠前端 `path !== "/"` 兜着），
        空 chunk 还会以空内容参与 FTS 打分。
        """
        self.assertEqual(self.store.get_tree("/", 10), [])
        self.assertEqual(self.store.db.open_table(self.store.CHUNK_TABLE).count_rows(), 0)

    def test_tree_schema_declares_timestamps(self) -> None:
        names = set(self.store.db.open_table(self.store.TREE_TABLE).schema.names)
        self.assertIn("created_at", names)
        self.assertIn("updated_at", names)


class UpsertTests(StoreTestBase):
    def test_repeated_upsert_keeps_a_single_row(self) -> None:
        """同一 path 反复写入只能有一条记录（重复条目事故的正面回归）。"""
        self.store.upsert_tree_node(_node("/a.md", chunk_count=0))
        self.store.upsert_tree_node(_node("/a.md", chunk_count=7))

        rows = self.store.get_tree("/", 10)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["chunk_count"], 7)

    def test_replace_chunks_does_not_accumulate(self) -> None:
        chunks = chunk_text("alpha\nbeta\ngamma", "/a.md", max_tokens=8, overlap_tokens=0)
        self.store.replace_chunks("/a.md", chunks)
        self.store.replace_chunks("/a.md", chunks)

        stored = self.store.get_chunks("/a.md")
        self.assertEqual(len(stored), len(chunks))
        self.assertEqual(len({c["chunk_id"] for c in stored}), len(chunks))

    def test_chunks_are_returned_in_index_order(self) -> None:
        chunks = chunk_text("\n".join(f"line {i}" for i in range(60)), "/a.md", max_tokens=20)
        self.store.replace_chunks("/a.md", list(reversed(chunks)))

        indices = [c["chunk_index"] for c in self.store.get_chunks("/a.md")]
        self.assertEqual(indices, sorted(indices))


class QuotingTests(StoreTestBase):
    def test_paths_containing_quotes_are_handled(self) -> None:
        """文件名带单引号不能把过滤谓词拼坏。"""
        path = '/it\'s a "file".md'
        chunks = chunk_text("content here", path, max_tokens=50)
        self.store.upsert_tree_node(_node(path))
        self.store.replace_chunks(path, chunks)

        self.assertIsNotNone(self.store.get_node(path))
        self.assertEqual(len(self.store.get_chunks(path)), len(chunks))

        self.store.delete_node(path)
        self.assertIsNone(self.store.get_node(path))
        self.assertEqual(self.store.get_chunks(path), [])

    def test_delete_does_not_remove_sibling_with_shared_prefix(self) -> None:
        """删 `/docs` 不能顺手删掉 `/docs-archive`。"""
        for path in ("/docs", "/docs/inner.md", "/docs-archive.md"):
            self.store.upsert_tree_node(_node(path))

        self.store.delete_node("/docs")

        remaining = {r["path"] for r in self.store.get_tree("/", 10)}
        self.assertEqual(remaining, {"/docs-archive.md"})


class FullTextReassemblyTests(StoreTestBase):
    def test_overlapping_chunks_reassemble_to_the_original(self) -> None:
        """全文预览由分块拼回；重叠区段不能出现重复正文。"""
        text = "\n".join(f"line {i} with a few words" for i in range(200))
        chunks = chunk_text(text, "/a.md", max_tokens=100, overlap_tokens=30)
        self.store.replace_chunks("/a.md", chunks)

        self.assertEqual(self.store.get_file_text("/a.md"), text)

    def test_missing_file_yields_empty_text(self) -> None:
        self.assertEqual(self.store.get_file_text("/nope.md"), "")


class FullTextSearchTests(StoreTestBase):
    def _index(self, path: str, text: str) -> None:
        chunks = chunk_text(text, path, max_tokens=80, overlap_tokens=0)
        self.store.upsert_tree_node(_node(path, chunk_count=len(chunks)))
        self.store.replace_chunks(path, chunks)
        self.store.ensure_fts_index()

    def test_fulltext_search_actually_returns_hits(self) -> None:
        """核心回归：检索必须真的能搜到东西。"""
        from app.kb.search import KBSearchService

        self._index("/notes.md", "LanceDB is a vector database\nit supports full text search\n")
        svc = KBSearchService(self.store)

        outcome = asyncio.run(svc.search("vector database", "/", "fulltext", 5))
        self.assertGreater(len(outcome.hits), 0)
        self.assertEqual(outcome.mode_used, "fulltext")
        self.assertIsNone(outcome.degraded_reason)

    def test_newly_added_rows_are_searchable_without_rebuilding_the_index(self) -> None:
        """新增分块无需重建索引即可召回（依赖 LanceDB 对未索引片段的扫描）。

        这条锁住的是一个性能/正确性权衡：如果哪天该行为变了，就必须改回
        "每次上传后重建索引"，否则新上传的文件搜不到。
        """
        from app.kb.search import KBSearchService

        self._index("/first.md", "alpha content here")
        self._index("/second.md", "alpha appears again in another file")

        outcome = asyncio.run(KBSearchService(self.store).search("alpha", "/", "fulltext", 10))
        self.assertEqual(
            {h["file_path"] for h in outcome.hits},
            {"/first.md", "/second.md"},
        )

    def test_empty_knowledge_base_returns_empty_not_error(self) -> None:
        """空库是"确实没有内容"，不是故障——不能报错也不能建不了索引就崩。"""
        from app.kb.search import KBSearchService

        outcome = asyncio.run(KBSearchService(self.store).search("anything", "/", "fulltext", 5))
        self.assertEqual(outcome.hits, [])
        self.assertFalse(self.store.fts_index_ready())

    def test_chinese_substring_queries_hit(self) -> None:
        """中文必须能按词/子串检索到。

        回归背景：LanceDB 默认的 `simple` 分词器把一整串连续 CJK 当成**单个
        词元**，正文"甲方：某某科技有限公司"只有完整查询 `某某科技有限公司`
        能命中，搜"有限公司""保密协议""违约"全是 0 结果——对中文用户等于检索
        坏掉。修法是改用 n-gram 分词器（见 `store.FTS_TOKENIZER_KWARGS`）。
        """
        from app.kb.search import KBSearchService

        self._index(
            "/合同.docx",
            "甲方：某某科技有限公司\n乙方签署本保密协议后应当承担违约责任\n服务费总额十二万元",
        )
        svc = KBSearchService(self.store)

        for query in ("有限公司", "保密协议", "违约", "服务费", "某某科技有限公司"):
            with self.subTest(query=query):
                outcome = asyncio.run(svc.search(query, "/", "fulltext", 5))
                self.assertGreater(len(outcome.hits), 0, f"中文查询 {query!r} 应当有命中")

    def test_english_queries_still_work_under_ngram_tokenizer(self) -> None:
        """换成 n-gram 不能把英文检索搞坏。"""
        from app.kb.search import KBSearchService

        self._index("/db.md", "LanceDB is an embedded vector database for AI applications")
        svc = KBSearchService(self.store)

        for query in ("vector database", "database", "embedded"):
            with self.subTest(query=query):
                outcome = asyncio.run(svc.search(query, "/", "fulltext", 5))
                self.assertGreater(len(outcome.hits), 0)

    def test_unrelated_content_is_not_matched(self) -> None:
        """n-gram 提升召回，但不能把无关内容也召回来。"""
        from app.kb.search import KBSearchService

        self._index("/a.md", "甲方：某某科技有限公司")
        self._index("/b.md", "今天的天气非常晴朗适合出门散步")

        outcome = asyncio.run(KBSearchService(self.store).search("有限公司", "/", "fulltext", 5))
        self.assertEqual({h["file_path"] for h in outcome.hits}, {"/a.md"})

    def test_legacy_index_is_rebuilt_when_tokenizer_config_changes(self) -> None:
        """存量库（旧布尔标记 / 旧签名）必须自动重建索引。

        不重建的话，升级后用户还在用坏掉的中文分词器，而这件事从界面上完全
        看不出来。
        """
        from app.kb.search import KBSearchService
        from app.kb.store import FTS_CONFIG_SIGNATURE

        self._index("/合同.docx", "甲方：某某科技有限公司")

        # 伪造"用旧分词器建过索引"的状态：只有布尔标记、没有签名。
        self.store._meta_set("fts_config", "")
        self.store._meta_set("fts_index_built", "1")
        self.assertFalse(self.store.fts_index_ready())

        self.store.ensure_fts_index()
        self.assertEqual(self.store._meta_get("fts_config"), FTS_CONFIG_SIGNATURE)

        outcome = asyncio.run(KBSearchService(self.store).search("有限公司", "/", "fulltext", 5))
        self.assertGreater(len(outcome.hits), 0)

    def test_prefix_filter_restricts_results(self) -> None:
        from app.kb.search import KBSearchService

        self._index("/docs/guide.md", "shared keyword lives here")
        self._index("/other/notes.md", "shared keyword also lives here")

        outcome = asyncio.run(KBSearchService(self.store).search("shared keyword", "/docs", "fulltext", 10))
        self.assertTrue(outcome.hits)
        self.assertTrue(all(h["file_path"].startswith("/docs/") for h in outcome.hits))


class DegradationTests(StoreTestBase):
    def test_semantic_without_embedder_raises_a_typed_error(self) -> None:
        """语义检索不可用必须报错，不能伪装成"没有结果"。"""
        from app.kb.search import KBSearchService, KBSemanticUnavailableError

        with self.assertRaises(KBSemanticUnavailableError) as cm:
            asyncio.run(KBSearchService(self.store).search("q", "/", "semantic", 5))
        self.assertEqual(cm.exception.code, "KB_SEMANTIC_UNAVAILABLE")

    def test_hybrid_without_embedder_reports_the_degradation(self) -> None:
        """hybrid 降级成全文时，用户有权知道自己拿到的不是所选模式。"""
        from app.kb.search import KBSearchService

        chunks = chunk_text("degradation must be visible", "/a.md", max_tokens=50)
        self.store.replace_chunks("/a.md", chunks)
        self.store.ensure_fts_index()

        outcome = asyncio.run(KBSearchService(self.store).search("visible", "/", "hybrid", 5))
        self.assertEqual(outcome.mode_used, "fulltext")
        self.assertEqual(outcome.degraded_reason, "KB_SEMANTIC_UNAVAILABLE")


class RrfTests(unittest.TestCase):
    def test_documents_hit_by_both_legs_rank_first(self) -> None:
        from app.kb.search import fuse_rrf

        fulltext = [{"chunk_id": "a"}, {"chunk_id": "b"}, {"chunk_id": "shared"}]
        vector = [{"chunk_id": "c"}, {"chunk_id": "shared"}]

        fused = fuse_rrf([fulltext, vector], limit=4)
        self.assertEqual(fused[0]["chunk_id"], "shared")
        self.assertEqual(len(fused), 4)

    def test_rows_without_the_key_are_skipped(self) -> None:
        from app.kb.search import fuse_rrf

        self.assertEqual(fuse_rrf([[{"no_id": 1}]], limit=5), [])


class VectorTableTests(StoreTestBase):
    def test_vector_table_is_absent_until_configured(self) -> None:
        self.assertIsNone(self.store.vector_state())
        self.assertEqual(self.store.search_vectors([0.1, 0.2], limit=5), [])

    def test_switching_model_rebuilds_the_table(self) -> None:
        """换 embedding 模型必须重建向量表——不同模型的向量空间不可比。"""
        self.assertTrue(self.store.ensure_vector_table("model-a", 4))
        self.assertFalse(self.store.ensure_vector_table("model-a", 4))
        self.assertEqual(self.store.vector_state(), ("model-a", 4))

        self.assertTrue(self.store.ensure_vector_table("model-b", 8))
        self.assertEqual(self.store.vector_state(), ("model-b", 8))

    def test_vectors_are_deleted_with_their_node(self) -> None:
        """漏删向量会留下指向已删 chunk 的孤儿，语义检索命中后查不到正文。"""
        self.store.ensure_vector_table("model-a", 3)
        self.store.replace_vectors(
            "/a.md",
            [{"chunk_id": "/a.md#0", "file_path": "/a.md", "vector": [0.1, 0.2, 0.3]}],
        )
        self.assertEqual(self.store.search_vectors([0.1, 0.2, 0.3], limit=5), ["/a.md#0"])

        self.store.delete_node("/a.md")
        self.assertEqual(self.store.search_vectors([0.1, 0.2, 0.3], limit=5), [])

    def test_get_chunks_by_ids_preserves_ranking_order(self) -> None:
        """向量检索的排名信息在按 id 取正文时不能丢。"""
        chunks = chunk_text("\n".join(f"line {i}" for i in range(40)), "/a.md", max_tokens=15)
        self.store.replace_chunks("/a.md", chunks)

        wanted = [chunks[2].chunk_id, chunks[0].chunk_id, chunks[1].chunk_id]
        got = [r["chunk_id"] for r in self.store.get_chunks_by_ids(wanted)]
        self.assertEqual(got, wanted)

    def test_clear_vectors_resets_state(self) -> None:
        self.store.ensure_vector_table("model-a", 3)
        self.store.clear_vectors()
        self.assertIsNone(self.store.vector_state())


class MigrationTests(unittest.TestCase):
    """v1（无版本标记、无时间戳列、带哨兵行）→ v2 的无损迁移。"""

    def setUp(self) -> None:
        _skip_without_backend()
        self.dir = tempfile.mkdtemp(prefix="kb-migrate-")

    def tearDown(self) -> None:
        shutil.rmtree(self.dir, ignore_errors=True)

    def _build_v1(self) -> None:
        """按历史实现的方式建库：哨兵行推断 schema，无时间戳、无 kb_meta。"""
        db = lancedb.connect(self.dir)
        db.create_table(
            "tree_nodes",
            data=[
                {
                    "path": "/",
                    "name": "root",
                    "is_dir": True,
                    "parent_path": "",
                    "depth": 0,
                    "file_type": "",
                    "size": 0,
                    "chunk_count": 0,
                },
                {
                    "path": "/legacy.md",
                    "name": "legacy.md",
                    "is_dir": False,
                    "parent_path": "/",
                    "depth": 1,
                    "file_type": ".md",
                    "size": 42,
                    "chunk_count": 2,
                },
            ],
        )
        db.create_table(
            "content_chunks",
            data=[
                {
                    "chunk_id": "__init__",
                    "file_path": "/",
                    "chunk_index": 0,
                    "content": "",
                    "start_line": 0,
                    "end_line": 0,
                    "token_count": 0,
                },
                {
                    "chunk_id": "/legacy.md:0",
                    "file_path": "/legacy.md",
                    "chunk_index": 0,
                    "content": "legacy content survives migration",
                    "start_line": 0,
                    "end_line": 1,
                    "token_count": 5,
                },
            ],
        )

    def test_migration_preserves_rows_and_adds_timestamps(self) -> None:
        from app.kb.store import KB_SCHEMA_VERSION, KnowledgeStore

        self._build_v1()
        before = time.time()
        store = KnowledgeStore(self.dir)

        rows = store.get_tree("/", 10)
        self.assertEqual([r["path"] for r in rows], ["/legacy.md"], "哨兵假根不该带进 v2")
        self.assertEqual(rows[0]["size"], 42, "旧数据必须无损保留")
        self.assertGreaterEqual(rows[0]["created_at"], before)

        chunks = store.get_chunks("/legacy.md")
        self.assertEqual(len(chunks), 1)
        self.assertIn("legacy content", chunks[0]["content"])

        self.assertEqual(store._meta_get("schema_version"), str(KB_SCHEMA_VERSION))

    def test_sentinel_chunk_is_removed(self) -> None:
        """空内容的 `__init__` 块会以空正文参与 FTS 打分，必须清掉。"""
        from app.kb.store import KnowledgeStore

        self._build_v1()
        store = KnowledgeStore(self.dir)

        all_ids = {r["chunk_id"] for r in store.db.open_table(store.CHUNK_TABLE).search().limit(100).to_list()}
        self.assertNotIn("__init__", all_ids)

    def test_migration_is_idempotent(self) -> None:
        from app.kb.store import KnowledgeStore

        self._build_v1()
        KnowledgeStore(self.dir)
        store = KnowledgeStore(self.dir)

        self.assertEqual(len(store.get_tree("/", 10)), 1)

    def test_empty_v1_database_is_migrated_too(self) -> None:
        """空的 v1 库也必须迁移，否则第一次写入才在 pyarrow 层报 schema 冲突。"""
        from app.kb.store import KnowledgeStore

        db = lancedb.connect(self.dir)
        db.create_table(
            "tree_nodes",
            schema=pa.schema(
                [
                    pa.field("path", pa.string()),
                    pa.field("name", pa.string()),
                    pa.field("is_dir", pa.bool_()),
                    pa.field("parent_path", pa.string()),
                    pa.field("depth", pa.int64()),
                    pa.field("file_type", pa.string()),
                    pa.field("size", pa.int64()),
                    pa.field("chunk_count", pa.int64()),
                ]
            ),
        )
        store = KnowledgeStore(self.dir)

        store.upsert_tree_node(_node("/fresh.md", chunk_count=1))
        self.assertEqual(len(store.get_tree("/", 10)), 1)


if __name__ == "__main__":
    unittest.main()
