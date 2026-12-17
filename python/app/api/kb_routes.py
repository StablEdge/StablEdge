"""Knowledge base HTTP routes.

注意：本模块**不在 import 期立即加载 lancedb**——`app.kb.store` / `app.kb.search`
依赖 lancedb runtime，但 P1-5 Phase 3 的 `codegen:sidecar` 流程需要在
**任意开发机 / CI 环境**（可能未安装可选 ML 依赖 lancedb / tantivy /
sentence-transformers）中都能构建 FastAPI 应用并导出 OpenAPI。

做法：`KnowledgeStore` / `KBSearchService` 改为 lazy import——模块级
`import` 只带 FastAPI / Pydantic / 存粹 wire 模型，路由真正执行时才触碰
lancedb。

**缺依赖时的行为**（曾经的坑）：lazy import 让本模块在没装 lancedb 的机器上
也能 import 成功，于是 `main.py` 里那圈 `except ImportError:` 兜底**再也不会
触发**——路由照常挂载，缺依赖变成请求期未捕获的 `ModuleNotFoundError`，前端
只看到一堆 500 traceback。因此依赖可用性由本模块的 `_require_kb_backend()`
在每个路由入口显式守卫，转成 `KB_BACKEND_UNAVAILABLE` envelope error，与
"KB 目录没配好"（`SCOPE_NOT_PUSHED`）落到同一套可读错误面。
"""

import asyncio
import importlib
import os
import time
from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, File, Form, UploadFile
from pydantic import BaseModel

from app.api._envelope import ApiEnvelope, ApiError, ApiSuccess, err, ok
from app.config import config
from app.kb.models import TreeNode
from app.scope_guard import ScopeNotPushedError, require_scope

if TYPE_CHECKING:  # pragma: no cover - 仅供类型检查器
    from app.kb.search import KBSearchService
    from app.kb.store import KnowledgeStore

router = APIRouter()

_store: "KnowledgeStore | None" = None
_search: "KBSearchService | None" = None

# 错误码字面量——与 `scope_guard.SCOPE_NOT_PUSHED` 同一治理风格，方便全仓搜索。
KB_BACKEND_UNAVAILABLE = "KB_BACKEND_UNAVAILABLE"


class KBBackendUnavailableError(RuntimeError):
    """KB runtime 依赖（`lancedb`）在当前环境不可 import。

    与 `ScopeNotPushedError` 并列为 KB 路由的第二类"拒绝服务"原因：前者是
    "用户/Host 还没配好 KB 目录"，后者是"这台机器没装 KB 后端"。两者都是
    可预期状态，都不该以 500 traceback 的形式糊到前端。
    """

    def __init__(self, module_name: str, detail: str) -> None:
        self.code = KB_BACKEND_UNAVAILABLE
        self.module_name = module_name
        super().__init__(
            f"{KB_BACKEND_UNAVAILABLE}: knowledge base backend unavailable — "
            f"Python package '{module_name}' is not installed in the sidecar "
            f"environment. Run `pip install -r python/requirements.txt`. "
            f"({detail})"
        )


def _require_kb_backend() -> None:
    """确认 `lancedb` 可 import，否则抛 `KBBackendUnavailableError`。

    只探测 `lancedb`：`app.kb.store` 仅依赖它，`app.kb.search` 的 BM25 /
    向量检索走 lancedb 内部的 tantivy 且已被 try/except 降级，
    `sentence-transformers` 当前没有任何 import 点。把探测面收窄到真正会让
    路由崩掉的那一个包，避免因为没装重型可选依赖就把整个 KB 判死。

    每次请求都真的探测一次是有意的：成功的 import 由 `sys.modules` 缓存，重复
    调用只是一次 dict 查找；失败的 import **不会**被负缓存，所以用户装好包之后
    不需要重启 sidecar 就能恢复。
    """
    try:
        importlib.import_module("lancedb")
    except ImportError as e:
        raise KBBackendUnavailableError("lancedb", str(e)) from e


def _kb_unavailable() -> ApiError | None:
    """KB 路由统一入口守卫：不可用则返回 envelope error，可用返回 `None`。

    收敛成单点而不是在 5 个路由里各写一遍 try/except，是因为守卫原因还会
    继续增加（P11 tenant 撤销等），分散写法容易漏掉新分支。用法：

    ```python
    if (blocked := _kb_unavailable()) is not None:
        return blocked
    ```
    """
    try:
        _require_kb_scope()
        _require_kb_backend()
    except ScopeNotPushedError as e:
        # 可重试：Host 推送 scope / 用户配好目录之后同一请求就能成功。
        return err(str(e), code=e.code, retryable=True)
    except KBBackendUnavailableError as e:
        # 不可重试：不装包，重试多少次都是同一个结果。
        return err(str(e), code=e.code, retryable=False)
    return None


def _require_kb_scope() -> None:
    """KB HTTP 路由统一守卫。

    评审 P4 第三轮发现：`KnowledgeStore(config.kb_db_path)` 在 `kb_db_path`
    为空时会经 `os.path.expanduser("")` → `""` → `Path("").mkdir(...)` 落到
    sidecar 进程的当前工作目录，违反 P4-A "sidecar 不得用空字符串 fallback"。

    本守卫等价于 `browser_tool` 等入口已采用的策略——
    凡是消费 `kb_db_path` 的路由统一拒绝服务，让"未推送 / 未配置"两种
    语义在前端落到同一条 envelope error code（`SCOPE_NOT_PUSHED`）。
    """
    require_scope("kb_db_path")


def _get_store() -> "KnowledgeStore":
    """惰性构造 `KnowledgeStore`。**调用方必须**先 `_require_kb_scope()`。

    缓存只在 `kb_db_path` 与上次构造时一致时生效；用户在设置页改 KB 目录
    后会触发新路径，需要重建实例。这里用 `(path, store)` 二元组缓存。
    """
    global _store, _store_path
    current_path = config.kb_db_path
    if _store is None or _store_path != current_path:
        from app.kb.store import KnowledgeStore

        _store = KnowledgeStore(current_path)
        _store_path = current_path
    return _store


def _get_search() -> "KBSearchService":
    """惰性构造 `KBSearchService`。**调用方必须**先 `_require_kb_scope()`。"""
    global _search, _search_path
    current_path = config.kb_db_path
    if _search is None or _search_path != current_path:
        from app.kb.search import KBSearchService

        _search = KBSearchService(_get_store())
        _search_path = current_path
    return _search


_store_path: str = ""
_search_path: str = ""


# ---------------------------------------------------------------------------
# Response models
#
# P1-5 Phase 3：把每条会被前端直接消费的 `/api/v1/kb/*` 路由的 response
# shape 固定成 Pydantic 模型，确保 `openapi-typescript` 能生成稳定的 TS
# 类型而不是退化成 `Record<string, unknown>`。
#
# 注意：`KBTreeEntry` / `KBChunkEntry` **不直接复用** `TreeNode` /
# `ContentChunk`——`models.py` 里那两个是"入库模型"（含 `parent_path` /
# `depth` 等存储字段），wire 层消费只关心 `path / name / is_dir / size /
# chunk_count` 等检索/展示字段。把两个概念拆开避免未来改入库字段时污染
# wire。
# ---------------------------------------------------------------------------


class KBTreeEntry(BaseModel):
    """单个树节点（目录或文件）的 wire 形状。"""

    path: str
    name: str
    is_dir: bool
    parent_path: str = ""
    depth: int = 0
    file_type: str = ""
    #: 解码后正文的 UTF-8 字节数。
    size: int = 0
    chunk_count: int = 0
    #: epoch 秒。前端用 `new Date(sec * 1000)` 本地化显示。
    created_at: float = 0.0
    updated_at: float = 0.0


class KBTreeResponse(BaseModel):
    path: str
    children: list[KBTreeEntry]


class KBSearchHit(BaseModel):
    """单条搜索命中。`_distance` / `_score` 等 LanceDB 内部字段不纳入 wire。"""

    chunk_id: str
    file_path: str
    chunk_index: int
    content: str
    start_line: int
    end_line: int
    token_count: int = 0


class KBSearchResponse(BaseModel):
    """检索结果 + **降级信息**。

    历史 wire 是裸 `list[KBSearchHit]`，于是"hybrid 实际只跑了全文"这件事
    在协议层无处表达，前端只能把降级后的结果当成用户选的模式的结果展示。
    `mode_used` / `degraded_reason` 就是为了让降级可见。
    """

    hits: list[KBSearchHit]
    #: 实际执行的模式：`hybrid` / `fulltext` / `semantic`。可能与请求的 `mode`
    #: 不同（例如 embedding 未配置时 hybrid 会退成 fulltext）。
    mode_used: str
    #: 降级原因错误码（`KB_SEMANTIC_UNAVAILABLE` / `KB_VECTOR_LEG_FAILED`），
    #: 未降级时为 `None`。
    degraded_reason: str | None = None


class KBUploadResult(BaseModel):
    path: str
    chunks: int
    size: int


class KBChunkEntry(BaseModel):
    chunk_id: str
    file_path: str
    chunk_index: int
    content: str
    start_line: int
    end_line: int
    token_count: int = 0


class KBFileDetail(BaseModel):
    """文件详情：元信息 + 分块 + 重建出的全文。

    供前端只读详情抽屉一次取全，避免"列表 → 元信息 → 分块 → 全文"四次往返。
    `text` 是由分块按行号拼回的——知识库**不保存原始文件**，只存抽取后的
    文本，所以这里给出的是"入库后的正文"而不是原始文件字节。
    """

    node: KBTreeEntry
    chunks: list[KBChunkEntry]
    text: str
    #: 当前生效的 token 计数方式（`tiktoken:<encoding>` 或 `estimate`）。
    #: 暴露给 UI 是为了不让"token 数"看起来比实际更权威。
    tokenizer: str


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@router.get("/tree", response_model=ApiEnvelope(KBTreeResponse))
async def get_tree(root: str = "/", depth: int = 3) -> ApiSuccess[KBTreeResponse] | ApiError:
    if (blocked := _kb_unavailable()) is not None:
        return blocked

    store = _get_store()
    nodes = await asyncio.to_thread(store.get_tree, root, depth)
    entries = [KBTreeEntry(**_coerce_tree_row(n)) for n in nodes]
    return ok(KBTreeResponse(path=root, children=entries))


@router.get("/search", response_model=ApiEnvelope(KBSearchResponse))
async def search(
    q: str,
    prefix: str = "/",
    mode: str = "hybrid",
    limit: int = 10,
) -> ApiSuccess[KBSearchResponse] | ApiError:
    if (blocked := _kb_unavailable()) is not None:
        return blocked

    from app.kb.search import SEARCH_MODES, KBSearchError

    if mode not in SEARCH_MODES:
        return err(
            f"unknown search mode '{mode}'; expected one of {', '.join(SEARCH_MODES)}",
            code="KB_SEARCH_MODE_INVALID",
            retryable=False,
        )

    svc = _get_search()
    try:
        outcome = await svc.search(q, prefix, mode, limit)
    except KBSearchError as e:
        # 检索**不能执行**（语义模式未配 embedding、索引损坏）与"执行了没结果"
        # 必须在协议层分开——历史实现把前者吞成空结果，用户无从判断。
        return err(str(e), code=e.code, retryable=False)

    hits = [KBSearchHit(**_coerce_chunk_row(r)) for r in outcome.hits]
    return ok(
        KBSearchResponse(
            hits=hits,
            mode_used=outcome.mode_used,
            degraded_reason=outcome.degraded_reason,
        )
    )


@router.post("/upload", response_model=ApiEnvelope(KBUploadResult))
async def upload(
    file: UploadFile = File(...),
    path: str = Form("/"),
) -> ApiSuccess[KBUploadResult] | ApiError:
    if (blocked := _kb_unavailable()) is not None:
        return blocked

    from app.kb.chunker import chunk_text
    from app.kb.extract import KBUnsupportedFileError, extract_text

    store = _get_store()
    filename = file.filename or "unknown"
    raw = await file.read()

    try:
        content = await asyncio.to_thread(extract_text, filename, raw)
    except KBUnsupportedFileError as e:
        # 明确拒绝而不是把乱码写进库：历史实现用 `errors="replace"` 让 PDF /
        # GBK 文本"上传成功"却永远搜不到内容。
        return err(str(e), code=e.code, retryable=False)

    parent = path if path.endswith("/") else path + "/"
    file_path = f"{path.rstrip('/')}/{filename}"

    chunks = await asyncio.to_thread(
        chunk_text,
        content,
        file_path,
        max_tokens=config.kb_chunk_tokens,
        overlap_tokens=config.kb_chunk_overlap_tokens,
    )

    now = time.time()
    existing = await asyncio.to_thread(store.get_node, file_path)
    node = TreeNode(
        path=file_path,
        name=filename,
        is_dir=False,
        parent_path=parent.rstrip("/") or "/",
        depth=file_path.count("/"),
        file_type=os.path.splitext(filename)[1],
        # 字节数而不是字符数：UI 上显示的是"大小"，中文文本按字符算会比磁盘
        # 实际体积小 2/3。
        size=len(content.encode("utf-8")),
        chunk_count=len(chunks),
        # 重复上传保留首次入库时间，只推进 updated_at。
        created_at=float(existing.get("created_at") or now) if existing else now,
        updated_at=now,
    )

    # 单次 upsert（历史实现在这里前后各 `add` 一次，每次上传留两条同 path 的
    # 树记录），且分块整体替换（否则重复上传会新旧并存、检索命中两份）。
    def _persist() -> None:
        store.replace_chunks(file_path, chunks)
        store.upsert_tree_node(node)
        store.ensure_fts_index()

    await asyncio.to_thread(_persist)

    return ok(KBUploadResult(path=file_path, chunks=len(chunks), size=node.size))


@router.delete("/{path:path}", response_model=ApiEnvelope(type(None)))
async def delete_node(path: str) -> ApiSuccess[None] | ApiError:
    if (blocked := _kb_unavailable()) is not None:
        return blocked

    store = _get_store()
    await asyncio.to_thread(store.delete_node, f"/{path}")
    return ok(None)


@router.get("/detail/{path:path}", response_model=ApiEnvelope(KBFileDetail))
async def get_file_detail(path: str) -> ApiSuccess[KBFileDetail] | ApiError:
    """文件详情：元信息 + 分块 + 重建全文，供前端只读详情抽屉一次取全。"""
    if (blocked := _kb_unavailable()) is not None:
        return blocked

    from app.kb.chunker import active_tokenizer

    store = _get_store()
    file_path = f"/{path}"
    node = await asyncio.to_thread(store.get_node, file_path)
    if node is None:
        return err(
            f"knowledge base entry not found: {file_path}",
            code="KB_NODE_NOT_FOUND",
            retryable=False,
        )

    def _load() -> tuple[list[dict[str, Any]], str]:
        return store.get_chunks(file_path), store.get_file_text(file_path)

    chunks, text = await asyncio.to_thread(_load)
    return ok(
        KBFileDetail(
            node=KBTreeEntry(**_coerce_tree_row(node)),
            chunks=[KBChunkEntry(**_coerce_chunk_row(r)) for r in chunks],
            text=text,
            tokenizer=active_tokenizer(),
        )
    )


# ---------------------------------------------------------------------------
# Internal: row coercion
#
# LanceDB `to_list()` 返回的 dict 可能包含 `_score` / `_distance` / embedding
# 向量等内部字段，直接喂给 `KBTreeEntry.model_validate` 会触发 extra field
# 拒收（Pydantic v2 默认 `model_config = {"extra": "ignore"}` 并非全局开启）。
# 这里用手搓 coercion 把仅 wire 字段挑出来，显式忽略非契约字段——后续若
# 新增 wire 字段，必须同时扩 `KB*` 模型和 `_coerce_*_row`，双边可见。
# ---------------------------------------------------------------------------

_TREE_FIELDS = (
    "path",
    "name",
    "is_dir",
    "parent_path",
    "depth",
    "file_type",
    "size",
    "chunk_count",
    "created_at",
    "updated_at",
)

_CHUNK_FIELDS = (
    "chunk_id",
    "file_path",
    "chunk_index",
    "content",
    "start_line",
    "end_line",
    "token_count",
)


def _coerce_tree_row(row: dict[str, Any]) -> dict[str, Any]:
    return {k: row[k] for k in _TREE_FIELDS if k in row}


def _coerce_chunk_row(row: dict[str, Any]) -> dict[str, Any]:
    return {k: row[k] for k in _CHUNK_FIELDS if k in row}
