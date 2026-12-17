"""Long-term memory scope/route constants — Rust↔Python 契约单一来源。

值必须与 `src-tauri/src/security/memory.rs` 中同名常量严格一致；长度与额度上限来自
`protocol/recall-v1/memory-entry.schema.json` 生成的 `generated_memory_contract`。
"""

from app.recall.generated_memory_contract import (
    MEMORY_CATALOG_MAX_TITLES_PER_SCOPE,
    MEMORY_DEEP_MAX_CHARS,
    MEMORY_EXPERIENCE_MAX_CHARS,
    MEMORY_TITLE_MAX_CHARS,
    THREAD_MEMORY_MAX_ENTRIES,
    THREAD_MEMORY_MAX_TOTAL_CHARS,
)

# system prompt 里的记忆外壳与标题在 memory_prompt_constants；这里同名导出，沿用既有引用。
from app.tools.memory_prompt_constants import (
    LONG_TERM_MEMORY_CONTEXT_INTRO,
    MEMORY_BLOCK_EMPTY,
    MEMORY_CATALOG_MORE,
    MEMORY_HEADING_CATALOG,
    MEMORY_HEADING_CATALOG_PROJECT,
    MEMORY_HEADING_CATALOG_USER,
    MEMORY_HEADING_PROJECT_DEEP,
    MEMORY_HEADING_USER_DEEP,
    MEMORY_RULES_BLOCK,
)

MEMORY_SCOPE_USER = "user"
MEMORY_SCOPE_PROJECT = "project"
# 会话级记忆：只属于当前对话，宿主按 thread_id 隔离，值与 Rust `THREAD_MEMORY_SCOPE` 一致。
MEMORY_SCOPE_THREAD = "thread"
# 长期记忆的两个范围：系统提示词注入、审批卡额度只认这两个。
MEMORY_LONG_TERM_SCOPES = (MEMORY_SCOPE_USER, MEMORY_SCOPE_PROJECT)
# memory 工具接受的全部范围。
MEMORY_SCOPES = (*MEMORY_LONG_TERM_SCOPES, MEMORY_SCOPE_THREAD)
# 会话级条目编号前缀，与 Rust `THREAD_MEMORY_ID_PREFIX` 一致：update / forget 凭它分流，免审批也只认它。
THREAD_MEMORY_ID_PREFIX = "tm-"
MEMORY_ACTION_READ = "read"
MEMORY_ACTION_SEARCH = "search"
MEMORY_ACTION_APPEND = "append"
MEMORY_ACTION_GET = "get"
MEMORY_ACTION_UPDATE = "update"
MEMORY_ACTION_FORGET = "forget"
# 按编号定位条目的动作：scope 可不传；传了必须与条目实际所属范围一致。
MEMORY_BY_ID_ACTIONS = frozenset({MEMORY_ACTION_GET, MEMORY_ACTION_UPDATE, MEMORY_ACTION_FORGET})
# 带修订号乐观锁的动作：缺修订号或修订号过期时，错误里带当前修订号。
MEMORY_REVISIONED_ACTIONS = frozenset({MEMORY_ACTION_UPDATE, MEMORY_ACTION_FORGET})
# 项目归属由宿主解析，模型只选范围；各 action 共用这段描述（拍平口径见 memory_schema_constants）。
MEMORY_SCOPE_DESCRIPTION = (
    f"'{MEMORY_SCOPE_USER}' (all projects), '{MEMORY_SCOPE_PROJECT}' (the current workspace) "
    f"or '{MEMORY_SCOPE_THREAD}' (only this conversation; no kind or title, ids start with "
    f"'{THREAD_MEMORY_ID_PREFIX}'). Required for read, search and append. Optional for get, "
    "update and forget: omit it, or pass the scope the entry belongs to; a different value fails "
    "with MEMORY_SCOPE_MISMATCH. The host binds project and thread scope automatically; "
    "never append a path, workspace id or project name."
)
MEMORY_INVALID_SCOPE_MESSAGE = (
    "Invalid scope '{scope}'; use '"
    + "', '".join(MEMORY_SCOPES)
    + "'. Project and thread scope are bound by the host; do not pass a path or workspace id."
)
MEMORY_KIND_REQUIRED_MESSAGE = (
    "kind is required for '" + MEMORY_SCOPE_USER + "' and '" + MEMORY_SCOPE_PROJECT + "' memory (deep or experience)."
)
MEMORY_KIND_DEEP = "deep"
MEMORY_KIND_EXPERIENCE = "experience"
MEMORY_APPROVAL_FIELD = "approval"
MEMORY_EXPECTED_REVISION_FIELD = "expected_revision"

MEMORY_ROUTE_READ = "/secure/memory/read"
MEMORY_ROUTE_APPEND = "/secure/memory/append"
MEMORY_ROUTE_SEARCH = "/secure/memory/search"
MEMORY_ROUTE_GET = "/secure/memory/get"
MEMORY_ROUTE_UPDATE = "/secure/memory/update"
MEMORY_ROUTE_FORGET = "/secure/memory/forget"
MEMORY_ROUTE_DUPLICATE = "/secure/memory/duplicate"
#: 读、搜、取、查重的超时；写入要长于宿主写入队列的 10 s 等待（`routes/memory/constants.rs`）。
MEMORY_READ_TIMEOUT_S = 10.0
MEMORY_WRITE_TIMEOUT_S = 15.0
#: 长期记忆确认卡上的合卡键（私有字段）：确认门在下发卡片前取走，不进事件，见 `memory_proposal_groups`。
MEMORY_GROUP_CARD_FIELD = "_memory_group"
THREAD_MEMORY_ROUTE_LIST = "/secure/memory/thread/list"
THREAD_MEMORY_ROUTE_APPEND = "/secure/memory/thread/append"
THREAD_MEMORY_ROUTE_UPDATE = "/secure/memory/thread/update"
THREAD_MEMORY_ROUTE_FORGET = "/secure/memory/thread/forget"

MEMORY_EMPTY_MESSAGE = "(no memory stored yet)"
MEMORY_APPEND_EMPTY_MESSAGE = "Note must not be empty."

# 会话级记忆在每轮动态区块里的标题；条目格式 `- [编号 r修订号] 正文`。
THREAD_MEMORY_HEADING = (
    f"本对话记忆（{{entries}}/{THREAD_MEMORY_MAX_ENTRIES} 条，{{chars}}/{THREAD_MEMORY_MAX_TOTAL_CHARS} 字；"
    'memory(action="update"/"forget", memory_id="<编号>", expected_revision=<r 后的数字>) 维护）'
)
THREAD_MEMORY_LINE = "- [{id} r{revision}] {text}"

__all__ = [
    "LONG_TERM_MEMORY_CONTEXT_INTRO",
    "MEMORY_ACTION_APPEND",
    "MEMORY_ACTION_FORGET",
    "MEMORY_ACTION_GET",
    "MEMORY_ACTION_READ",
    "MEMORY_ACTION_SEARCH",
    "MEMORY_ACTION_UPDATE",
    "MEMORY_APPEND_EMPTY_MESSAGE",
    "MEMORY_BY_ID_ACTIONS",
    "MEMORY_REVISIONED_ACTIONS",
    "MEMORY_APPROVAL_FIELD",
    "MEMORY_BLOCK_EMPTY",
    "MEMORY_CATALOG_MAX_TITLES_PER_SCOPE",
    "MEMORY_CATALOG_MORE",
    "MEMORY_DEEP_MAX_CHARS",
    "MEMORY_EMPTY_MESSAGE",
    "MEMORY_EXPECTED_REVISION_FIELD",
    "MEMORY_EXPERIENCE_MAX_CHARS",
    "MEMORY_HEADING_CATALOG",
    "MEMORY_HEADING_CATALOG_PROJECT",
    "MEMORY_HEADING_CATALOG_USER",
    "MEMORY_HEADING_PROJECT_DEEP",
    "MEMORY_HEADING_USER_DEEP",
    "MEMORY_INVALID_SCOPE_MESSAGE",
    "MEMORY_KIND_DEEP",
    "MEMORY_KIND_EXPERIENCE",
    "MEMORY_KIND_REQUIRED_MESSAGE",
    "MEMORY_LONG_TERM_SCOPES",
    "MEMORY_GROUP_CARD_FIELD",
    "MEMORY_READ_TIMEOUT_S",
    "MEMORY_WRITE_TIMEOUT_S",
    "MEMORY_ROUTE_APPEND",
    "MEMORY_ROUTE_DUPLICATE",
    "MEMORY_ROUTE_FORGET",
    "MEMORY_ROUTE_GET",
    "MEMORY_ROUTE_READ",
    "MEMORY_ROUTE_SEARCH",
    "MEMORY_ROUTE_UPDATE",
    "MEMORY_RULES_BLOCK",
    "MEMORY_SCOPES",
    "MEMORY_SCOPE_DESCRIPTION",
    "MEMORY_SCOPE_PROJECT",
    "MEMORY_SCOPE_THREAD",
    "MEMORY_SCOPE_USER",
    "MEMORY_TITLE_MAX_CHARS",
    "THREAD_MEMORY_HEADING",
    "THREAD_MEMORY_ID_PREFIX",
    "THREAD_MEMORY_LINE",
    "THREAD_MEMORY_ROUTE_APPEND",
    "THREAD_MEMORY_ROUTE_FORGET",
    "THREAD_MEMORY_ROUTE_LIST",
    "THREAD_MEMORY_ROUTE_UPDATE",
]
