"""知识库检索：BM25 全文、向量语义、以及两者的 RRF 融合。

## 历史实现为什么三种模式全都恒返回空

1. `KnowledgeStore` 从来没在 `content` 列上建 FTS 索引，`query_type="fts"`
   必然抛异常；
2. `content_chunks` 没有向量列也没注册 embedding 函数，`query_type="vector"`
   同样必然抛异常；
3. 每个检索方法都套着 `except Exception: results = []`，把上面两个异常**静默**
   吞成"没有结果"。

于是 UI 上三个模式按钮都是装饰品，而且用户无法区分"知识库里确实没有"与
"检索链路根本没搭起来"。本模块的纪律因此是：**失败必须可见**。索引没建好、
embedding 没配置，都要以明确的异常/降级原因返回，不允许伪装成空结果。

## 为什么自己做 RRF 而不用 LanceDB 的 `query_type="hybrid"`

原生 hybrid 要求向量列与 embedding 函数注册在**同一张表**上，换 embedding
模型就要改表结构。本模块把向量索引拆到独立的向量表（见 `app.kb.embedding`
与 P2 的 `chunk_vectors`），换模型只需重建那一张表；代价是融合要自己做。
Reciprocal Rank Fusion 只依赖两侧的排名而不依赖分数量纲（BM25 分数与余弦
距离不可直接比较），正好适配。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from app.kb.store import KnowledgeStore, sql_str

logger = logging.getLogger(__name__)

SEARCH_MODES = ("hybrid", "fulltext", "semantic")

#: RRF 的排名平滑常数。60 是原论文与主流实现的惯用值：让前几名的贡献差距
#: 不至于悬殊到某一路结果通吃。
_RRF_K = 60


class KBSearchError(RuntimeError):
    """检索无法执行（区别于"执行了但没有结果"）。"""

    code = "KB_SEARCH_FAILED"


class KBSemanticUnavailableError(KBSearchError):
    """语义检索所需的 embedding 未配置或不可用。"""

    code = "KB_SEMANTIC_UNAVAILABLE"

    def __init__(self, detail: str) -> None:
        super().__init__(f"{self.code}: semantic search requires a configured embedding model ({detail})")


@dataclass
class SearchOutcome:
    """一次检索的完整结果，**包含降级信息**。

    `degraded_reason` 是这个类存在的理由：hybrid 在 embedding 不可用时会退成
    纯全文检索，用户有权知道自己拿到的不是他选的那个模式，而不是拿着一份
    看起来正常的结果去怀疑知识库内容。
    """

    hits: list[dict]
    mode_used: str
    degraded_reason: str | None = None


class KBSearchService:
    """知识库检索服务。

    Args:
        store: 数据层。
        embedder: 可选的向量化器；`None` 表示语义检索不可用（`semantic` 直接
            报错、`hybrid` 降级为全文并说明原因）。接口见
            `app.kb.embedding.Embedder`。
    """

    def __init__(self, store: KnowledgeStore, embedder=None):
        self.store = store
        self.embedder = embedder

    # -- 全文 --------------------------------------------------------------

    async def search_fulltext(self, query: str, path_prefix: str = "/", limit: int = 10) -> SearchOutcome:
        """BM25 全文检索。"""
        self.store.ensure_fts_index()
        if not self.store.fts_index_ready():
            # 空知识库：没有任何分块可索引。这是"确实没有内容"，不是故障。
            return SearchOutcome(hits=[], mode_used="fulltext")

        table = self.store.db.open_table(self.store.CHUNK_TABLE)
        builder = table.search(query, query_type="fts")
        if path_prefix and path_prefix != "/":
            builder = builder.where(f"file_path LIKE {sql_str(path_prefix.rstrip('/') + '/%')}", prefilter=True)
        # 异常**不**捕获：索引损坏 / 查询语法问题必须上抛到路由层转 envelope
        # error，这正是历史实现吞掉的那一类信息。
        hits = builder.limit(limit).to_list()
        return SearchOutcome(hits=hits, mode_used="fulltext")

    # -- 语义 --------------------------------------------------------------

    async def search_semantic(self, query: str, path_prefix: str = "/", limit: int = 10) -> SearchOutcome:
        """向量语义检索。embedding 未配置时抛 [`KBSemanticUnavailableError`]。"""
        if self.embedder is None:
            raise KBSemanticUnavailableError("no embedder configured")
        hits = await self._vector_hits(query, path_prefix, limit)
        return SearchOutcome(hits=hits, mode_used="semantic")

    async def _vector_hits(self, query: str, path_prefix: str, limit: int) -> list[dict]:
        vector = await self.embedder.embed_query(query)
        chunk_ids = self.store.search_vectors(vector, limit=limit)
        if not chunk_ids:
            return []
        rows = self.store.get_chunks_by_ids(chunk_ids)
        if path_prefix and path_prefix != "/":
            prefix = path_prefix.rstrip("/") + "/"
            rows = [r for r in rows if (r.get("file_path") or "").startswith(prefix)]
        return rows[:limit]

    # -- 融合 --------------------------------------------------------------

    async def search_hybrid(self, query: str, path_prefix: str = "/", limit: int = 10) -> SearchOutcome:
        """BM25 + 向量的 RRF 融合；embedding 不可用时降级为纯全文并说明原因。"""
        fulltext = await self.search_fulltext(query, path_prefix, limit)

        if self.embedder is None:
            return SearchOutcome(
                hits=fulltext.hits,
                mode_used="fulltext",
                degraded_reason="KB_SEMANTIC_UNAVAILABLE",
            )

        try:
            vector_hits = await self._vector_hits(query, path_prefix, limit)
        except Exception as e:
            # 向量一路失败不该让整次检索失败——全文结果仍然有价值。但必须把
            # 降级原因带出去，不能静默。
            logger.warning("hybrid search: vector leg failed, degrading to fulltext: %s", e)
            return SearchOutcome(
                hits=fulltext.hits,
                mode_used="fulltext",
                degraded_reason="KB_VECTOR_LEG_FAILED",
            )

        fused = fuse_rrf([fulltext.hits, vector_hits], limit=limit)
        return SearchOutcome(hits=fused, mode_used="hybrid")

    # -- 分发 --------------------------------------------------------------

    async def search(self, query: str, path_prefix: str = "/", mode: str = "hybrid", limit: int = 10) -> SearchOutcome:
        if mode == "fulltext":
            return await self.search_fulltext(query, path_prefix, limit)
        if mode == "semantic":
            return await self.search_semantic(query, path_prefix, limit)
        return await self.search_hybrid(query, path_prefix, limit)


def fuse_rrf(result_lists: list[list[dict]], *, limit: int, key: str = "chunk_id") -> list[dict]:
    """Reciprocal Rank Fusion：按各路排名倒数之和重排。

    只用排名不用分数——BM25 的 `_score` 与向量的 `_distance` 量纲不同、方向
    相反，直接加权求和需要先做分数归一化，而归一化在结果集很小时极不稳定。
    """
    scores: dict[str, float] = {}
    rows: dict[str, dict] = {}
    for results in result_lists:
        for rank, row in enumerate(results):
            row_key = row.get(key)
            if row_key is None:
                continue
            scores[row_key] = scores.get(row_key, 0.0) + 1.0 / (_RRF_K + rank + 1)
            rows.setdefault(row_key, row)
    ordered = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    return [rows[k] for k, _ in ordered[:limit]]
