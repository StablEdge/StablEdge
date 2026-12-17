"""云盘（drive_*）动作的常量：动作名、接口路径、读取上限与知识库云盘链接格式。

接口取自《Storage API 接口文档》§5.1 / §5.5–§5.11 / §5.15；链接格式与前端
`src/features/knowledge-base/cloud-link/constants.ts` 两端值必须一致。
文本知识库自身的常量仍在 ``constants.py``（已接近行数上限，云盘的不往那里加）。
"""

from __future__ import annotations

# ---- 知识库云盘链接：[文件名](stabledge-cloud://object/<uuid>) ----
CLOUD_LINK_SCHEME = "stabledge-cloud"
CLOUD_LINK_OBJECT_PREFIX = f"{CLOUD_LINK_SCHEME}://object/"

# ---- 只读动作（Chat / researcher 也可用）----
ACTION_DRIVE_LIST = "drive_list"
ACTION_DRIVE_SEARCH = "drive_search"
ACTION_DRIVE_INFO = "drive_info"
ACTION_DRIVE_READ = "drive_read"
ACTION_DRIVE_QUOTA = "drive_quota"
ACTION_DRIVE_FAVORITES = "drive_favorites"
DRIVE_READ_ACTIONS: frozenset[str] = frozenset(
    {
        ACTION_DRIVE_LIST,
        ACTION_DRIVE_SEARCH,
        ACTION_DRIVE_INFO,
        ACTION_DRIVE_READ,
        ACTION_DRIVE_QUOTA,
        ACTION_DRIVE_FAVORITES,
    }
)

# ---- 写本机工作区（只在 Agent 模式；走宿主 Security Gateway）----
ACTION_DRIVE_DOWNLOAD = "drive_download"
#: 写本机的动作；不对 Chat / researcher / 无人值守只读档开放。
DRIVE_LOCAL_WRITE_ACTIONS: frozenset[str] = frozenset({ACTION_DRIVE_DOWNLOAD})

# ---- 写云盘动作：由 B 部分实现，名字先定下，A 不注册 ----
ACTION_DRIVE_MKDIR = "drive_mkdir"
ACTION_DRIVE_UPLOAD = "drive_upload"
ACTION_DRIVE_REPLACE = "drive_replace"
ACTION_DRIVE_FAVORITE = "drive_favorite"
DRIVE_CLOUD_WRITE_ACTIONS: frozenset[str] = frozenset(
    {ACTION_DRIVE_MKDIR, ACTION_DRIVE_UPLOAD, ACTION_DRIVE_REPLACE, ACTION_DRIVE_FAVORITE}
)

# ---- 接口路径（相对 STORAGE_API_PREFIX）----
PATH_SEARCH = "/search"
PATH_FAVORITES = "/favorites"
PATH_QUOTA = "/quota"
DISPOSITION_ATTACHMENT = "attachment"

# ---- 分页与读取上限 ----
DRIVE_PAGE_SIZE_DEFAULT = 50
DRIVE_SEARCH_PAGE_SIZE_DEFAULT = 20
#: drive_read 单次返回给模型的正文上限（字符）；更长的用 offset 续读。
DRIVE_READ_MAX_CHARS = 60_000
#: 5.15 inline 退回读取时最多拉取的字节，超过就不读（避免把大文件整份拉进内存）。
DRIVE_INLINE_MAX_BYTES = 4 * 1024 * 1024
DRIVE_NAME_QUERY_MAX_CHARS = 100

# ---- text_pack skipped reason（接口文档 §5.1）→ 给模型的说明 ----
SKIP_NOT_VISIBLE = "not_visible"
SKIP_NOT_INDEXED = "not_indexed"
SKIP_EXTRACT_FAILED = "extract_failed"
SKIP_UNSUPPORTED = "unsupported"
SKIP_TOO_LARGE = "too_large"
TEXT_PACK_SKIP_REASONS: dict[str, str] = {
    SKIP_NOT_VISIBLE: "文件不存在或无权访问",
    SKIP_NOT_INDEXED: "文件还没有建立文本索引，暂时读不到正文",
    SKIP_EXTRACT_FAILED: "服务端抽取正文失败",
    SKIP_UNSUPPORTED: "该文件类型不支持抽取正文",
    SKIP_TOO_LARGE: "文件过大，服务端不抽取正文",
}
#: 这些 reason 下可以退回 5.15 inline 直接读原文（仅限文本类 MIME）。
INLINE_FALLBACK_REASONS: frozenset[str] = frozenset({SKIP_NOT_INDEXED, SKIP_EXTRACT_FAILED, SKIP_UNSUPPORTED})
INLINE_TEXT_MIME_PREFIXES: tuple[str, ...] = ("text/",)
INLINE_TEXT_MIME_TYPES: frozenset[str] = frozenset(
    {"application/json", "application/xml", "application/x-yaml", "application/yaml", "application/csv"}
)

# ---- 返回字段 ----
FIELD_REASON = "reason"
FIELD_REASON_TEXT = "reason_text"
FIELD_NEXT_OFFSET = "next_offset"
