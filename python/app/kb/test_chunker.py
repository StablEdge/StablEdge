"""分块器回归。

覆盖历史事故：上传路由硬编码"每 50 行一块"、把空格分词的词数写进
`token_count`，导致既无法配置分块粒度，也没有任何一处真的知道一块多少
token（中文文本尤其失真）。
"""

from __future__ import annotations

import unittest

from app.config import AppConfig
from app.kb import chunker
from app.kb.chunker import (
    DEFAULT_CHUNK_OVERLAP_TOKENS,
    DEFAULT_CHUNK_TOKENS,
    chunk_text,
    count_tokens,
)


class TokenCountTests(unittest.TestCase):
    def test_cjk_counts_more_tokens_than_naive_word_split(self) -> None:
        """中文正文的 token 数必须显著大于"空格分词词数"。

        历史实现 `len(line.split())` 对"这是一段中文文本"只算 1，于是 50 行
        中文被当成几十个 token，分块预算完全失效。
        """
        text = "这是一段用于验证分块预算的中文文本，不含任何空格分隔。"
        self.assertEqual(len(text.split()), 1)
        self.assertGreater(count_tokens(text), 10)

    def test_empty_text_is_zero(self) -> None:
        self.assertEqual(count_tokens(""), 0)

    def test_estimate_fallback_is_used_when_tiktoken_missing(self) -> None:
        """tiktoken 不可用时必须退到估算而不是抛错。

        桌面端不能假设有网——tiktoken 首次使用要下载 BPE 词表。
        """
        original_encoder, original_resolved = chunker._encoder, chunker._encoder_resolved
        try:
            chunker._encoder, chunker._encoder_resolved = None, True
            self.assertEqual(chunker.active_tokenizer(), "estimate")
            self.assertGreater(count_tokens("hello world, this is plain english"), 0)
            self.assertGreater(count_tokens("中文按逐字估算"), 5)
        finally:
            chunker._encoder, chunker._encoder_resolved = original_encoder, original_resolved


class ChunkTextTests(unittest.TestCase):
    def test_empty_text_yields_no_chunks(self) -> None:
        self.assertEqual(chunk_text("", "/a.md"), [])

    def test_respects_token_budget(self) -> None:
        text = "\n".join(f"line {i} with a handful of words in it" for i in range(200))
        chunks = chunk_text(text, "/a.md", max_tokens=100, overlap_tokens=0)

        self.assertGreater(len(chunks), 1)
        # 允许**轻微**超预算：单行不切断，最后一行可能把块顶过预算。
        worst = max(c.token_count for c in chunks)
        self.assertLess(worst, 100 + max(count_tokens(line) for line in text.split("\n")) + 1)

    def test_line_ranges_cover_the_whole_document(self) -> None:
        """行号必须精确且覆盖全文——检索结果显示行号、全文预览靠它拼回。"""
        text = "\n".join(f"line {i}" for i in range(120))
        chunks = chunk_text(text, "/a.md", max_tokens=60, overlap_tokens=0)

        self.assertEqual(chunks[0].start_line, 0)
        self.assertEqual(chunks[-1].end_line, 120)
        for prev, nxt in zip(chunks, chunks[1:], strict=False):
            self.assertEqual(nxt.start_line, prev.end_line)

    def test_overlap_makes_consecutive_chunks_share_lines(self) -> None:
        text = "\n".join(f"line {i} with several words to spend budget" for i in range(150))
        chunks = chunk_text(text, "/a.md", max_tokens=120, overlap_tokens=40)

        self.assertGreater(len(chunks), 2)
        for prev, nxt in zip(chunks, chunks[1:], strict=False):
            self.assertLess(nxt.start_line, prev.end_line, "重叠块必须回退若干行")
            self.assertGreater(nxt.start_line, prev.start_line, "必须严格前进，否则不收敛")

    def test_prefers_paragraph_boundary(self) -> None:
        """块尾能落在空行上时就该落在空行上，而不是把段落切两半。"""
        paragraph = ["sentence one here", "sentence two here", "sentence three here", ""]
        text = "\n".join(paragraph * 40)
        chunks = chunk_text(text, "/a.md", max_tokens=60, overlap_tokens=0)

        lines = text.split("\n")
        boundary_cuts = sum(1 for c in chunks[:-1] if not lines[c.end_line - 1].strip())
        self.assertGreater(boundary_cuts, 0, "至少部分切口应对齐到空行")

    def test_single_oversized_line_still_advances(self) -> None:
        """单行超预算时必须照样收下，否则循环不前进。"""
        text = "x " * 5000 + "\nshort tail"
        chunks = chunk_text(text, "/a.md", max_tokens=10, overlap_tokens=5)

        self.assertGreaterEqual(len(chunks), 1)
        self.assertEqual(chunks[-1].end_line, 2)

    def test_non_positive_budget_means_single_chunk(self) -> None:
        text = "\n".join(f"line {i}" for i in range(500))
        chunks = chunk_text(text, "/a.md", max_tokens=0)

        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0].content, text)

    def test_overlap_larger_than_budget_is_clamped(self) -> None:
        """重叠 >= 预算会让切分原地打转，必须被夹住。"""
        text = "\n".join(f"line {i} with words" for i in range(80))
        chunks = chunk_text(text, "/a.md", max_tokens=30, overlap_tokens=999)

        self.assertGreater(len(chunks), 1)
        for prev, nxt in zip(chunks, chunks[1:], strict=False):
            self.assertGreater(nxt.start_line, prev.start_line)

    def test_chunk_ids_are_index_based_and_unique(self) -> None:
        """`chunk_id` 用序号而非起始行号：重新上传后旧 id 不会变成孤儿。"""
        text = "\n".join(f"line {i}" for i in range(100))
        chunks = chunk_text(text, "/dir/a.md", max_tokens=40, overlap_tokens=10)

        ids = [c.chunk_id for c in chunks]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(ids[0], "/dir/a.md#0")


class ChunkDefaultsTests(unittest.TestCase):
    def test_config_defaults_match_chunker_constants(self) -> None:
        """`config` 与 `chunker` 的默认值必须一致。

        两处各写一份字面量是刻意的（chunker 不该反向依赖 config），代价是
        要用这条测试锁住，避免只改一边。
        """
        cfg = AppConfig()
        self.assertEqual(cfg.kb_chunk_tokens, DEFAULT_CHUNK_TOKENS)
        self.assertEqual(cfg.kb_chunk_overlap_tokens, DEFAULT_CHUNK_OVERLAP_TOKENS)


if __name__ == "__main__":
    unittest.main()
