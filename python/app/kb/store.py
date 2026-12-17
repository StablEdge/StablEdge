"""LanceDB 知识库存储层。

## 为什么表结构由本模块显式声明

历史实现靠"插一行哨兵数据让 LanceDB 推断 schema"建表（`tree_nodes` 里一条
`path="/"` 的假根、`content_chunks` 里一条 `chunk_id="__init__"` 的空块）。
代价是：schema 是推断出来的副产物，谁也说不清权威形状在哪；哨兵行还会漏进
`get_tree()` 的结果里，靠前端 `n.path !== "/"` 兜着。现在改为用 pyarrow
schema 显式建空表，形状真源就在 [`TREE_SCHEMA`] / [`CHUNK_SCHEMA`]。

## Schema 版本与迁移

[`KB_SCHEMA_VERSION`] 存在 `kb_meta` 表里。打开库时对不上就迁移；v1（无版本
标记、`tree_nodes` 缺时间戳列）→ v2 的迁移是**无损**的：旧行读出来补上
`created_at`/`updated_at` 再写回新表，`content_chunks` 形状没变所以不动。

## 全文检索索引

`ensure_fts_index()` 在 `content` 列上建 LanceDB 原生 FTS 索引。**新增数据不需要
重建**——实测新增行在未索引片段上走 flat scan 也能被检出（`optimize()` 只影响
排序质量与查询性能，不影响召回正确性）。历史实现从来没建过这个索引，导致
`query_type="fts"` 必然抛异常、被 `search.py` 的空 `except` 吞掉、三种检索模式
全部恒返回空。

分词器**必须**是 n-gram 而不是默认的 `simple`，否则中文检索形同报废；理由与
参数取值见 [`FTS_TOKENIZER_KWARGS`]。分词配置带签名（[`FTS_CONFIG_SIGNATURE`]），
签名变化会让老库在下次 `ensure_fts_index()` 时自动重建索引。
"""

from __future__ import annotations

import os
import time
from pathlib import Path

import lancedb
import pyarrow as pa
from lancedb.index import FTS

from app.kb.models import ContentChunk, TreeNode

#: `kb_meta` 里记录的表结构版本。**改动 [`TREE_SCHEMA`] / [`CHUNK_SCHEMA`]
#: 必须同时 +1 并在 `_migrate` 里补一条迁移分支**，否则老库会带着旧形状被
#: 当成新版打开，之后每次写入都在 pyarrow 层报 schema mismatch。
KB_SCHEMA_VERSION = 2

_META_SCHEMA_VERSION_KEY = "schema_version"
_META_FTS_INDEX_KEY = "fts_index_built"
_META_FTS_CONFIG_KEY = "fts_config"

#: FTS 索引的**分词配置**，与 [`FTS_CONFIG_SIGNATURE`] 一同构成"索引是否需要
#: 重建"的判据。
#:
#: `base_tokenizer="ngram"` 是为中文服务的关键一项。LanceDB 默认的 `simple`
#: 分词器按非字母数字边界切词，一整串连续 CJK 字符会变成**单个词元**——实测
#: 正文"甲方：某某科技有限公司"只能被完整查询 `某某科技有限公司` 命中，搜
#: "有限公司" / "保密协议" / "违约" 全部 0 结果。对中文用户来说这跟检索坏掉
#: 没区别。
#:
#: 为什么不用 `jieba`：LanceDB 的 jieba 分词器要从
#: `<local_appdata>/lance/language_models/jieba` 加载语言模型，需要额外下载，
#: 离线优先的桌面端拿不到（实测直接报 `Invalid directory path`）。
#:
#: 2~4 gram 的取值：2 覆盖"甲方 / 违约"这类双字词，4 覆盖"有限公司 / 保密协议"
#: 这类四字词；再放大只会让索引膨胀而边际收益很小。英文侧同时获得子串匹配
#: （`databases` 能命中 `database`），代价是精确度略降——个人知识库的搜索框里
#: 召回比精确更重要。
#:
#: `stem` / `remove_stop_words` 关掉：这两项是为**词**设计的，作用在 n-gram 上
#: 语义不成立（形如 `the` / `ing` 的 gram 会被当停用词丢掉，静默降低召回）。
FTS_TOKENIZER_KWARGS = {
    "base_tokenizer": "ngram",
    "ngram_min_length": 2,
    "ngram_max_length": 4,
    "stem": False,
    "remove_stop_words": False,
}

#: 写进 `kb_meta` 的分词配置签名。**改 [`FTS_TOKENIZER_KWARGS`] 必须同时改这里**
#: ——签名变化是老库自动重建索引的唯一触发条件，不改就会让存量用户一直用着
#: 旧分词器（而他们完全看不出来）。
FTS_CONFIG_SIGNATURE = "ngram-2-4-nostem-nostop"

TREE_SCHEMA = pa.schema(
    [
        pa.field("path", pa.string()),
        pa.field("name", pa.string()),
        pa.field("is_dir", pa.bool_()),
        pa.field("parent_path", pa.string()),
        pa.field("depth", pa.int64()),
        pa.field("file_type", pa.string()),
        pa.field("size", pa.int64()),
        pa.field("chunk_count", pa.int64()),
        # epoch 秒（float）而不是 pa.timestamp：wire 层直接 JSON 化给前端，
        # 前端用 `new Date(sec * 1000)` 本地化，中间不经时区转换。
        pa.field("created_at", pa.float64()),
        pa.field("updated_at", pa.float64()),
    ]
)

CHUNK_SCHEMA = pa.schema(
    [
        pa.field("chunk_id", pa.string()),
        pa.field("file_path", pa.string()),
        pa.field("chunk_index", pa.int64()),
        pa.field("content", pa.string()),
        pa.field("start_line", pa.int64()),
        pa.field("end_line", pa.int64()),
        pa.field("token_count", pa.int64()),
    ]
)


def sql_str(value: str) -> str:
    """把 *value* 转义成 LanceDB 过滤表达式里的字符串字面量。

    历史实现直接 f-string 拼 `path = "{path}"`，文件名里只要有一个引号就会
    把谓词拼坏——轻则删除失败，重则谓词退化成匹配更多行然后删掉别人的数据。
    单引号包裹 + 内部单引号翻倍是 SQL 标准写法，LanceDB 的过滤器解析器认。
    """
    return "'" + value.replace("'", "''") + "'"


class KnowledgeStore:
    """LanceDB 支撑的知识库：目录树 + 内容分块。"""

    TREE_TABLE = "tree_nodes"
    CHUNK_TABLE = "content_chunks"
    META_TABLE = "kb_meta"

    def __init__(self, db_path: str):
        expanded = os.path.expanduser(db_path)
        Path(expanded).mkdir(parents=True, exist_ok=True)
        self.db = lancedb.connect(expanded)
        self._ensure_tables()

    # -- 表结构 ------------------------------------------------------------

    def _table_names(self) -> list[str]:
        """已存在的表名。

        用 `list_tables()` 而不是 `table_names()`：后者自 lancedb 0.25 起被标记
        废弃，每次调用往 stderr 打一条 `DeprecatedWarning`——而宿主会把 sidecar
        stderr 逐行记进日志，等于给自己制造持续噪声。
        分页参数在桌面端知识库这个量级（表数量固定为 3~4 张）不需要处理。
        """
        return list(self.db.list_tables().tables)

    def _ensure_tables(self) -> None:
        existing = self._table_names()
        if self.META_TABLE not in existing:
            self.db.create_table(
                self.META_TABLE,
                schema=pa.schema([pa.field("key", pa.string()), pa.field("value", pa.string())]),
            )
        if self.TREE_TABLE not in existing:
            self.db.create_table(self.TREE_TABLE, schema=TREE_SCHEMA)
        if self.CHUNK_TABLE not in existing:
            self.db.create_table(self.CHUNK_TABLE, schema=CHUNK_SCHEMA)

        self._migrate()

    def _meta_get(self, key: str) -> str | None:
        table = self.db.open_table(self.META_TABLE)
        rows = table.search().where(f"key = {sql_str(key)}", prefilter=True).limit(1).to_list()
        return rows[0]["value"] if rows else None

    def _meta_set(self, key: str, value: str) -> None:
        table = self.db.open_table(self.META_TABLE)
        table.merge_insert("key").when_matched_update_all().when_not_matched_insert_all().execute(
            [{"key": key, "value": value}]
        )

    def _migrate(self) -> None:
        """把老库拉到 [`KB_SCHEMA_VERSION`]。"""
        raw = self._meta_get(_META_SCHEMA_VERSION_KEY)
        # 没有版本标记有两种情况：全新空库（刚被 `_ensure_tables` 建出来，已
        # 是最新形状）与 v1 老库（缺时间戳列）。用列是否存在区分，而不是靠
        # "表里有没有数据"——空的 v1 库也必须迁移，否则第一次写入才报错。
        current = int(raw) if raw and raw.isdigit() else (2 if self._tree_has_timestamps() else 1)

        if current < 2:
            self._migrate_v1_to_v2()

        self._meta_set(_META_SCHEMA_VERSION_KEY, str(KB_SCHEMA_VERSION))

    def _tree_has_timestamps(self) -> bool:
        names = set(self.db.open_table(self.TREE_TABLE).schema.names)
        return "created_at" in names and "updated_at" in names

    def _migrate_v1_to_v2(self) -> None:
        """v1 → v2：`tree_nodes` 补 `created_at` / `updated_at`。

        无损：旧行原样读出，时间戳补当前时刻（真实创建时间已经无从考证，
        写 0 会让 UI 显示 1970，不如老实用迁移时刻并在文档里登记）。
        `content_chunks` 形状未变，不动。
        """
        old_rows = self.db.open_table(self.TREE_TABLE).search().limit(100_000).to_list()
        now = time.time()
        migrated = []
        for row in old_rows:
            # 哨兵假根不带进新表——v2 起 schema 由 pyarrow 显式声明，不再需要
            # 用数据行去"教" LanceDB 表长什么样。
            if row.get("path") == "/":
                continue
            row.setdefault("created_at", now)
            row.setdefault("updated_at", now)
            migrated.append({field: row.get(field) for field in TREE_SCHEMA.names})

        self.db.drop_table(self.TREE_TABLE)
        self.db.create_table(self.TREE_TABLE, schema=TREE_SCHEMA)
        if migrated:
            self.db.open_table(self.TREE_TABLE).add(migrated)

        # v1 的 chunk 表里有一条 `chunk_id="__init__"` 的空哨兵块，它会以空
        # 内容参与 FTS 打分，清掉。
        chunks = self.db.open_table(self.CHUNK_TABLE)
        chunks.delete(f"chunk_id = {sql_str('__init__')}")

    def ensure_fts_index(self) -> None:
        """在 `content` 列上建原生 FTS 索引（幂等）。

        除首次建索引，还负责**分词配置变更时重建**：`kb_meta` 里记的签名与
        [`FTS_CONFIG_SIGNATURE`] 不一致就 `replace=True` 重建。存量库（签名缺失，
        或只有旧的 `fts_index_built="1"` 布尔标记）一律视为需要重建——否则升级
        后用户还在用旧分词器，而这件事从界面上完全看不出来。

        空表上建索引会失败（没有数据可索引），所以先看有没有行。
        """
        if self._meta_get(_META_FTS_CONFIG_KEY) == FTS_CONFIG_SIGNATURE:
            return
        table = self.db.open_table(self.CHUNK_TABLE)
        if table.count_rows() == 0:
            return
        table.create_index("content", config=FTS(**FTS_TOKENIZER_KWARGS), replace=True)
        self._meta_set(_META_FTS_CONFIG_KEY, FTS_CONFIG_SIGNATURE)
        self._meta_set(_META_FTS_INDEX_KEY, "1")

    def fts_index_ready(self) -> bool:
        return self._meta_get(_META_FTS_CONFIG_KEY) == FTS_CONFIG_SIGNATURE

    # -- 写入 --------------------------------------------------------------

    def upsert_tree_node(self, node: TreeNode) -> None:
        """按 `path` 覆盖写入一个节点。

        历史实现是纯 `table.add()`，而上传路由前后各调一次，于是**每上传一个
        文件产生两条同 path 的树记录**（一条 `chunk_count=0`、一条真实值），
        重复上传还会继续叠加、列表里出现重复条目。`merge_insert` 是 LanceDB
        的原生 upsert，一次调用解决。
        """
        table = self.db.open_table(self.TREE_TABLE)
        payload = {field: getattr(node, field) for field in TREE_SCHEMA.names}
        table.merge_insert("path").when_matched_update_all().when_not_matched_insert_all().execute([payload])

    def replace_chunks(self, file_path: str, chunks: list[ContentChunk]) -> None:
        """用 *chunks* 整体替换 *file_path* 的分块。

        先删后加而不是直接 add：重复上传同一个文件时，旧分块必须消失，否则
        检索会同时命中新旧两份内容，且 `chunk_index` 出现重复。
        """
        table = self.db.open_table(self.CHUNK_TABLE)
        table.delete(f"file_path = {sql_str(file_path)}")
        if chunks:
            table.add([{field: getattr(c, field) for field in CHUNK_SCHEMA.names} for c in chunks])

    # -- 读取 --------------------------------------------------------------

    def get_tree(self, root: str = "/", depth: int = 3) -> list[dict]:
        table = self.db.open_table(self.TREE_TABLE)
        results = table.search().where(f"depth <= {depth}", prefilter=True).limit(1000).to_list()
        if root != "/":
            results = [r for r in results if r["path"].startswith(root)]
        results.sort(key=lambda r: r.get("path") or "")
        return results

    def get_node(self, path: str) -> dict | None:
        table = self.db.open_table(self.TREE_TABLE)
        rows = table.search().where(f"path = {sql_str(path)}", prefilter=True).limit(1).to_list()
        return rows[0] if rows else None

    def get_chunks_by_ids(self, chunk_ids: list[str]) -> list[dict]:
        """按 `chunk_id` 批量取块，返回顺序与 *chunk_ids* 一致。

        顺序必须保持：向量检索返回的是按距离排好的 id 列表，而 LanceDB 的
        `where ... IN` 不保证行序，直接返回会把排名信息丢掉。
        """
        if not chunk_ids:
            return []
        table = self.db.open_table(self.CHUNK_TABLE)
        joined = ", ".join(sql_str(cid) for cid in chunk_ids)
        rows = table.search().where(f"chunk_id IN ({joined})", prefilter=True).limit(len(chunk_ids)).to_list()
        by_id = {r["chunk_id"]: r for r in rows}
        return [by_id[cid] for cid in chunk_ids if cid in by_id]

    def get_chunks(self, file_path: str) -> list[dict]:
        table = self.db.open_table(self.CHUNK_TABLE)
        rows = table.search().where(f"file_path = {sql_str(file_path)}", prefilter=True).limit(100_000).to_list()
        rows.sort(key=lambda r: r.get("chunk_index", 0))
        return rows

    def get_file_text(self, file_path: str) -> str:
        """把分块按顺序拼回全文，供前端只读预览。

        知识库**不保存原始文件**，只存解码后的文本分块，所以"全文"只能这样
        重建。分块是按行切且不重叠地覆盖原文（重叠只发生在 token 级分块的
        overlap 里，见 `chunker.py`），拼接时按 `start_line` 去重防止 overlap
        区段出现重复正文。
        """
        chunks = self.get_chunks(file_path)
        if not chunks:
            return ""
        lines: list[str] = []
        next_line = 0
        for chunk in chunks:
            start = int(chunk.get("start_line", 0))
            body = (chunk.get("content") or "").split("\n")
            if start >= next_line:
                lines.extend(body)
                next_line = start + len(body)
            else:
                # overlap：只补当前已输出行数之后的部分。
                keep = next_line - start
                if keep < len(body):
                    lines.extend(body[keep:])
                    next_line = start + len(body)
        return "\n".join(lines)

    # -- 向量表 ------------------------------------------------------------
    #
    # 向量**刻意不放进** `content_chunks`：向量列的维度是建表时固定的，跟
    # embedding 模型绑死，换模型就得动主表结构、连正文一起重建。拆成独立表
    # 后，换模型只需 drop + 重灌这一张，正文与 FTS 索引完全不受影响。
    # 代价是 hybrid 检索要自己做 RRF 融合（见 `search.py`）。

    VECTOR_TABLE = "chunk_vectors"

    _META_VECTOR_MODEL_KEY = "vector_model"
    _META_VECTOR_DIM_KEY = "vector_dim"

    @staticmethod
    def _vector_schema(dim: int) -> pa.Schema:
        return pa.schema(
            [
                pa.field("chunk_id", pa.string()),
                pa.field("file_path", pa.string()),
                pa.field("vector", pa.list_(pa.float32(), dim)),
            ]
        )

    def vector_state(self) -> tuple[str, int] | None:
        """返回向量表当前绑定的 `(model_id, dim)`；未建表时 `None`。"""
        model = self._meta_get(self._META_VECTOR_MODEL_KEY)
        dim = self._meta_get(self._META_VECTOR_DIM_KEY)
        if not model or not dim or not dim.isdigit():
            return None
        if self.VECTOR_TABLE not in self._table_names():
            return None
        return model, int(dim)

    def ensure_vector_table(self, model_id: str, dim: int) -> bool:
        """确保向量表存在且与 `(model_id, dim)` 匹配。

        Returns:
            `True` 表示表是新建/重建的（调用方需要重新灌全部向量），
            `False` 表示已有表可直接用。

        换 embedding 模型（或同名模型换了维度）必须重建：不同模型的向量空间
        不可比，混着存会让检索结果毫无意义。这里**宁可丢向量也不混用**——
        正文在 `content_chunks` 里，重灌只是再算一遍 embedding。
        """
        state = self.vector_state()
        if state == (model_id, dim):
            return False
        if self.VECTOR_TABLE in self._table_names():
            self.db.drop_table(self.VECTOR_TABLE)
        self.db.create_table(self.VECTOR_TABLE, schema=self._vector_schema(dim))
        self._meta_set(self._META_VECTOR_MODEL_KEY, model_id)
        self._meta_set(self._META_VECTOR_DIM_KEY, str(dim))
        return True

    def replace_vectors(self, file_path: str, rows: list[dict]) -> None:
        """用 *rows* 整体替换 *file_path* 的向量（与 `replace_chunks` 同纪律）。"""
        if self.VECTOR_TABLE not in self._table_names():
            return
        table = self.db.open_table(self.VECTOR_TABLE)
        table.delete(f"file_path = {sql_str(file_path)}")
        if rows:
            table.add(rows)

    def search_vectors(self, vector: list[float], limit: int = 10) -> list[str]:
        """按向量近邻返回 `chunk_id` 列表（已按距离升序）。

        向量表不存在（未配置 embedding）时返回空列表而不是报错——调用方
        `search.py` 已经在更上层区分了"未配置"与"没结果"两种语义。
        """
        if self.VECTOR_TABLE not in self._table_names():
            return []
        table = self.db.open_table(self.VECTOR_TABLE)
        if table.count_rows() == 0:
            return []
        rows = table.search(vector).limit(limit).to_list()
        return [r["chunk_id"] for r in rows]

    def clear_vectors(self) -> None:
        """删掉整张向量表与其 meta 标记（关闭 embedding / 换模型前调用）。"""
        if self.VECTOR_TABLE in self._table_names():
            self.db.drop_table(self.VECTOR_TABLE)
        self._meta_set(self._META_VECTOR_MODEL_KEY, "")
        self._meta_set(self._META_VECTOR_DIM_KEY, "")

    # -- 删除 --------------------------------------------------------------

    def delete_node(self, path: str) -> None:
        """删除节点及其子树对应的树记录、分块与向量。

        向量必须一起删：漏掉会留下指向已删除 `chunk_id` 的孤儿向量，语义
        检索命中后 `get_chunks_by_ids` 查不到正文，表现为"结果数比 limit 少"
        这种极难定位的现象。
        """
        prefix = sql_str(path.rstrip("/") + "/%")
        self.db.open_table(self.TREE_TABLE).delete(f"path = {sql_str(path)} OR path LIKE {prefix}")
        self.db.open_table(self.CHUNK_TABLE).delete(f"file_path = {sql_str(path)} OR file_path LIKE {prefix}")
        if self.VECTOR_TABLE in self._table_names():
            self.db.open_table(self.VECTOR_TABLE).delete(f"file_path = {sql_str(path)} OR file_path LIKE {prefix}")
