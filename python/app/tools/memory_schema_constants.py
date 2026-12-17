"""memory 工具写给模型的 schema 描述与工具说明。

model-hub 会把各 action 的参数拍平成一份顶层 schema，这里的描述必须对所有 action 都成立，
并且与 ``memory_inputs`` 各分支实际接受的参数一致。
"""

from app.tools.memory_constants import MEMORY_SCOPE_THREAD

MEMORY_REVISION_DESCRIPTION = (
    "The entry's current revision: the number after 'r' in thread_memory, or 'revision' returned "
    "by get. Always pass it. If it is omitted or stale nothing is changed, and the error carries "
    "current_revision; retry with that value."
)
MEMORY_TOOL_DESCRIPTION = (
    "Unified memory tool. Long-term memory is either deep (always in context) or "
    "experience (only its title is listed; fetch the full text with get or search). "
    "Use read/search/get to recall durable context, append to save a deep or experience "
    "memory, update to revise or promote/demote an authorized entry, and forget only "
    f"when the user authorizes deletion. scope='{MEMORY_SCOPE_THREAD}' keeps notes for this conversation "
    "only: no kind, no approval, listed every turn and kept verbatim through compaction. "
    "Parameters per action: read: scope; search: scope, query, limit?, tags?, kind?; "
    "append: scope, text, kind (required for user/project), title (required for experience), tags?; "
    "get: memory_id, scope?; update: memory_id, text, expected_revision, scope?, kind?, title?, tags?; "
    "forget: memory_id, expected_revision, scope?. On get/update/forget the entry is found by "
    "memory_id; scope may be omitted, and if given it must equal the entry's own scope."
)

__all__ = ["MEMORY_REVISION_DESCRIPTION", "MEMORY_TOOL_DESCRIPTION"]
