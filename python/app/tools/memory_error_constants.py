"""memory 工具对模型的回执文案与结构化错误字段（sidecar 工具层生成，不跨进程）。

错误码常量与公开错误收敛在 ``public_errors.py``；这里只放回执固定句、文案模板和字段名。
"""

from app.tools.memory_constants import MEMORY_SCOPE_THREAD, MEMORY_SCOPE_USER

MEMORY_NOT_FOUND_MESSAGE = "Memory entry not found."

#: 全局对话（不属于任何项目）读写项目记忆时宿主的拒绝码（``security/server/routes/memory.rs``，值必须一致）。
MEMORY_PROJECT_UNAVAILABLE = "MEMORY_PROJECT_UNAVAILABLE"
MEMORY_PROJECT_UNAVAILABLE_MESSAGE = (
    f'当前是全局对话，没有项目记忆；请改用 scope="{MEMORY_SCOPE_USER}"（全局记忆）'
    f'或 scope="{MEMORY_SCOPE_THREAD}"（本对话记忆）。'
)
#: 会话没有项目工作区时读项目记忆的拒绝码：系统提示词注入按「没有项目记忆」处理，不记告警。
MEMORY_NO_PROJECT_CODES = ("MEMORY_PROJECT_REQUIRED", MEMORY_PROJECT_UNAVAILABLE)
MEMORY_FORGOTTEN_MESSAGE = "Memory forgotten."

# Q-286 写入排队、去重与审批（docs/error-codes.md §9.6.2）。宿主产生的码与
# `src-tauri/src/security/server/routes/memory/constants.rs` 同值。
MEMORY_HOST_BUSY = "MEMORY_HOST_BUSY"
MEMORY_APPROVAL_INVALID = "MEMORY_APPROVAL_INVALID"
#: sidecar 产生：确认卡限时内没人作答；网关请求超时。
MEMORY_APPROVAL_TIMEOUT = "MEMORY_APPROVAL_TIMEOUT"
MEMORY_HOST_TIMEOUT = "MEMORY_HOST_TIMEOUT"
MEMORY_HOST_BUSY_MESSAGE = "宿主忙，写入没有执行；可以稍后重试一次。"
MEMORY_APPROVAL_INVALID_MESSAGE = "审批凭证无效或已过期（5 分钟），未写入；需要重新发起。"
MEMORY_HOST_TIMEOUT_MESSAGE = (
    "记忆服务响应超时。read / search / get 可以直接重试；"
    "append / update / forget 可能已经生效，先 search 或 get 核对再决定要不要重试。"
)
MEMORY_APPROVAL_TIMEOUT_MESSAGE = (
    "Error: " + MEMORY_APPROVAL_TIMEOUT + ": 用户在限时内没有作答，记忆未写入。"
    "本轮不要重试；有必要的话在回复里请用户确认。 (retryable=false)"
)

# 成功回执（不是错误）：完全相同不写、相近照写附提示、update 内容未变。
MEMORY_DUPLICATE_MESSAGE = (
    "已有完全相同的记忆 {id}（r{revision}），未重复写入（也可能是同组审批已写入）；"
    "要改内容就 update 它。"
)
MEMORY_SIMILAR_HINT = "与 {id} 相近，若是同一件事请 update 那条并 forget 新条。"
MEMORY_UNCHANGED_MESSAGE = "新内容与现状相同，未修改；修订号仍是 {revision}。"
MEMORY_RESULT_FIELD_DUPLICATE = "duplicate"
MEMORY_RESULT_FIELD_DUPLICATE_OF = "duplicate_of"
MEMORY_RESULT_FIELD_SIMILAR_TO = "similar_to"
MEMORY_RESULT_FIELD_UNCHANGED = "unchanged"
MEMORY_MATCH_EXACT = "exact"
#: 修订号冲突时附上的现状摘要字数。
MEMORY_CONFLICT_PREVIEW_CHARS = 160
MEMORY_ERROR_FIELD_CURRENT_PREVIEW = "current_preview"

# 结构化错误（见 public_errors.structured_tool_error）的字段名，模型据此直接重试。
MEMORY_ERROR_FIELD_MEMORY_ID = "memory_id"
MEMORY_ERROR_FIELD_SCOPE = "scope"
MEMORY_ERROR_FIELD_ENTRY_SCOPE = "entry_scope"
MEMORY_ERROR_FIELD_CURRENT_REVISION = "current_revision"
MEMORY_ERROR_FIELD_EXPECTED_REVISION = "expected_revision"

MEMORY_SCOPE_MISMATCH_MESSAGE = (
    "该条目属于 {entry_scope}，而你传入的是 {scope}：去掉 scope，或改成 {entry_scope} 后重试。"
)
MEMORY_REVISION_REQUIRED_MESSAGE = (
    "{action} 缺少 expected_revision：该条目当前修订号为 {current_revision}，"
    "确认要改的就是这一版后带上 expected_revision={current_revision} 重试。"
)
MEMORY_REVISION_CONFLICT_MESSAGE = (
    "这条记忆已被修改：你传入的修订号是 {expected_revision}，当前修订号为 {current_revision}；"
    "确认内容后带上 expected_revision={current_revision} 重试。"
)

# 本对话记忆超额（#24）：附上可以合并或删掉的条目（按字数从长到短）和改法示例。
#: 宿主的超额错误码（``memory/thread.rs``，值必须一致）。
THREAD_BUDGET_CODE = "MEMORY_THREAD_BUDGET_EXCEEDED"
THREAD_BUDGET_CANDIDATES_MAX = 8
THREAD_BUDGET_PREVIEW_CHARS = 40
THREAD_BUDGET_HINT = (
    "可整理的条目在下一行 candidates（按字数从长到短）。已完成的任务用 "
    'memory(action="forget", memory_id="<编号>", expected_revision=<修订号>) 删掉；'
    '相关的几条合并进一条：memory(action="update", memory_id="<编号>", text="<合并后的一句话>", '
    "expected_revision=<修订号>) 后 forget 其余几条，再重试这次写入。"
)
MEMORY_ERROR_FIELD_ENTRIES = "entries"
MEMORY_ERROR_FIELD_CHARS = "chars"
MEMORY_ERROR_FIELD_MAX_ENTRIES = "max_entries"
MEMORY_ERROR_FIELD_MAX_CHARS = "max_chars"
MEMORY_ERROR_FIELD_CANDIDATES = "candidates"
# candidates 里每条的字段：编号、修订号、字数（与 MEMORY_ERROR_FIELD_CHARS 同名）、开头几个字。
MEMORY_CANDIDATE_FIELD_ID = "id"
MEMORY_CANDIDATE_FIELD_REVISION = "revision"
MEMORY_CANDIDATE_FIELD_PREVIEW = "preview"

__all__ = [
    "MEMORY_APPROVAL_INVALID",
    "MEMORY_APPROVAL_INVALID_MESSAGE",
    "MEMORY_APPROVAL_TIMEOUT",
    "MEMORY_APPROVAL_TIMEOUT_MESSAGE",
    "MEMORY_CONFLICT_PREVIEW_CHARS",
    "MEMORY_DUPLICATE_MESSAGE",
    "MEMORY_ERROR_FIELD_CURRENT_PREVIEW",
    "MEMORY_HOST_BUSY",
    "MEMORY_HOST_BUSY_MESSAGE",
    "MEMORY_HOST_TIMEOUT",
    "MEMORY_HOST_TIMEOUT_MESSAGE",
    "MEMORY_MATCH_EXACT",
    "MEMORY_RESULT_FIELD_DUPLICATE",
    "MEMORY_RESULT_FIELD_DUPLICATE_OF",
    "MEMORY_RESULT_FIELD_SIMILAR_TO",
    "MEMORY_RESULT_FIELD_UNCHANGED",
    "MEMORY_SIMILAR_HINT",
    "MEMORY_UNCHANGED_MESSAGE",
    "MEMORY_CANDIDATE_FIELD_ID",
    "MEMORY_CANDIDATE_FIELD_PREVIEW",
    "MEMORY_CANDIDATE_FIELD_REVISION",
    "THREAD_BUDGET_CODE",
    "MEMORY_ERROR_FIELD_CANDIDATES",
    "MEMORY_ERROR_FIELD_CHARS",
    "MEMORY_ERROR_FIELD_ENTRIES",
    "MEMORY_ERROR_FIELD_MAX_CHARS",
    "MEMORY_ERROR_FIELD_MAX_ENTRIES",
    "THREAD_BUDGET_CANDIDATES_MAX",
    "THREAD_BUDGET_HINT",
    "THREAD_BUDGET_PREVIEW_CHARS",
    "MEMORY_ERROR_FIELD_CURRENT_REVISION",
    "MEMORY_ERROR_FIELD_ENTRY_SCOPE",
    "MEMORY_ERROR_FIELD_EXPECTED_REVISION",
    "MEMORY_ERROR_FIELD_MEMORY_ID",
    "MEMORY_ERROR_FIELD_SCOPE",
    "MEMORY_FORGOTTEN_MESSAGE",
    "MEMORY_NOT_FOUND_MESSAGE",
    "MEMORY_NO_PROJECT_CODES",
    "MEMORY_PROJECT_UNAVAILABLE",
    "MEMORY_PROJECT_UNAVAILABLE_MESSAGE",
    "MEMORY_REVISION_CONFLICT_MESSAGE",
    "MEMORY_REVISION_REQUIRED_MESSAGE",
    "MEMORY_SCOPE_MISMATCH_MESSAGE",
]
