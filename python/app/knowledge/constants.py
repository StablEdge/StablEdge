"""云端文本知识库（`knowledge` 工具）的接口路径、字段上限与对外文案。

数值逐条取自《Storage API 接口文档》§5.1–§5.15，与前端 `src/api/storageDocumentsConstants.ts`
同口径；改动前先核对后端文档。结构约定见《云端文本知识库接入方案》§2。
"""

from __future__ import annotations

import re

KNOWLEDGE_TOOL_NAME = "knowledge"

# ---- 动作 ----
ACTION_LIST = "list"
ACTION_SEARCH = "search"
ACTION_OUTLINE = "outline"
ACTION_READ = "read"
ACTION_CREATE = "create"
ACTION_UPDATE = "update"
ACTION_RENAME = "rename"
ACTION_RETRIEVE = "retrieve"
KNOWLEDGE_ACTIONS: tuple[str, ...] = (
    ACTION_LIST,
    ACTION_SEARCH,
    ACTION_RETRIEVE,
    ACTION_OUTLINE,
    ACTION_READ,
    ACTION_CREATE,
    ACTION_UPDATE,
    ACTION_RENAME,
)
KNOWLEDGE_READ_ACTIONS: frozenset[str] = frozenset(
    {ACTION_LIST, ACTION_SEARCH, ACTION_RETRIEVE, ACTION_OUTLINE, ACTION_READ}
)

# ---- 接口路径（相对租约 backend_url）----
STORAGE_API_PREFIX = "/api/v1/storage"
PATH_ROOT = ""
PATH_FOLDERS = "/folders"
PATH_OBJECTS = "/objects"
PATH_DOCUMENTS = "/documents"

OP_SEARCH = "search"
OP_SEARCH_BLOCKS = "search_blocks"
OP_OUTLINE = "outline"
OP_TEXT_PACK = "text_pack"
OP_UPDATE_CONTENT = "update_content"
OP_RENAME = "rename"
OP_RETRIEVE = "retrieve"

OBJECT_KIND_DOC = "doc"
OBJECT_KIND_FOLDER = "folder"
DISPOSITION_INLINE = "inline"
REPRESENTATION_ORIGINAL = "original"
NODE_TYPE_SECTION = "section"

#: 过渡方案 B4：各入口下固定的容器目录，知识库是它的下一层目录。
KB_CONTAINER_NAME = "文本知识库"

#: PATCH /storage/documents 的写入前提字段（接口文档 §5.2），值原样回传读取时拿到的带时区时间戳。
#: update_content 比对 `content_updated_at`，rename 比对 `updated_at`；move / reorder 带上会 422。
FIELD_EXPECTED_UPDATED_AT = "expected_updated_at"
FIELD_UPDATED_AT = "updated_at"
FIELD_CONTENT_UPDATED_AT = "content_updated_at"
PRECONDITION_OPS: frozenset[str] = frozenset({OP_UPDATE_CONTENT, OP_RENAME})

ENVELOPE_SUCCESS_CODE = 0
BIZ_CODE_REAL_NAME_REQUIRED = 4501
BIZ_CODE_POLICY_DENIED = 5501
#: 写入前提不一致：HTTP 409 + 信封 code=5502 + `data.error`；同名冲突则是 409 + code=409 + data=null。
BIZ_CODE_VERSION_CONFLICT = 5502
UB_ERROR_VERSION_CONFLICT = "STORAGE_VERSION_CONFLICT"

# ---- op=retrieve（接口文档 §5.1）----
RETRIEVE_TOP_K_MIN = 1
RETRIEVE_TOP_K_MAX = 50
RETRIEVE_TOP_K_DEFAULT = 10
RETRIEVE_MODE_HYBRID = "hybrid"
RETRIEVE_MODES: tuple[str, ...] = (RETRIEVE_MODE_HYBRID, "keyword", "vector")
DEGRADED_REASON_TEXT: dict[str, str] = {
    "embedding_not_configured": "未配置可用的向量模型",
    "embedding_unavailable": "向量服务暂不可用",
}

# ---- 字段上限 ----
UUID_PATTERN = re.compile(r"^[0-9a-fA-F]{32}$")
NAME_MAX_CHARS = 255
CONTENT_MAX_CHARS = 1_000_000
QUERY_MAX_CHARS = 100
PAGE_MIN = 1
PAGE_SIZE_MAX = 100
LIST_DEFAULT_PAGE_SIZE = 50
SEARCH_DEFAULT_PAGE_SIZE = 10
TEXT_PACK_MAX_OBJECTS = 20
#: 单次 read 返回给模型的正文上限；更长的文档用 offset 续读或按 section 读。
READ_MAX_CHARS = 60_000
SEARCH_SNIPPET_MAX_CHARS = 300
#: 后端 highlight 的正文窗口（命中词前 50 字起、共 150 字，接口文档 §5.1）；去标签后达到该长度视为结尾已被后端截断。
SEARCH_HIGHLIGHT_WINDOW_CHARS = 150
#: 截断摘要时往回找标点或空白的最大距离；找不到就硬截（多为无标点的长串中文）。
SNIPPET_BOUNDARY_LOOKBACK = 40
SNIPPET_ELLIPSIS = "…"
SNIPPET_BREAK_CHARS: frozenset[str] = frozenset("，。！？；：、,.!?;:)）]】」』》”’")
#: 用 parent_uuid 过滤检索结果时，取知识库文档清单的一页上限。
LIBRARY_FILTER_PAGE_SIZE = PAGE_SIZE_MAX
LIBRARY_MAX_PAGES = 10

# ---- 章节（outline 的 index 与 read 的 section_index 同源，见 structure.list_sections）----
#: 第一个标题之前的导语：编号与显示名。
PREAMBLE_INDEX = 0
PREAMBLE_TITLE = "（导语）"
SECTION_PATH_SEPARATOR = " > "
#: read 头信息里标注「按包含唯一匹配」。
SECTION_MATCH_PARTIAL = "partial"
#: 章节找不到 / 同名时，错误说明里最多列出的候选数与总字数。
SECTION_CANDIDATES_MAX = 40
SECTION_CANDIDATES_MAX_CHARS = 1200

# ---- 网络 ----
HTTP_TIMEOUT_SECONDS = 30.0
AUTH_RETRY_LIMIT = 1
HTTP_STATUS_UNAUTHORIZED = 401
HTTP_STATUS_FORBIDDEN = 403
HTTP_STATUS_NOT_FOUND = 404
HTTP_STATUS_CONFLICT = 409
HTTP_STATUS_TOO_LARGE = 413
HTTP_STATUS_UNPROCESSABLE = 422
HTTP_STATUS_SERVER_ERROR_MIN = 500
HTTP_STATUS_OK_MAX = 299
SERVER_DETAIL_MAX_CHARS = 200
LEASE_INVALIDATE_REASON = "knowledge storage 401"

# ---- 版本记录 ----
VERSION_CACHE_MAX_ENTRIES = 2000

# ---- 确认卡对比 ----
DIFF_MAX_HUNKS = 6
DIFF_HUNK_MAX_CHARS = 2000
