"""外部审批决定的 Agent 上下文包（0.4.7 P11，方案 §A6.1）的具名常量。

宿主侧同名字段见 ``src-tauri/src/issues/platform/ext_audit_constants.rs``（``B_*`` / ``T_*`` / ``MODE_*``）。
"""

from __future__ import annotations

ISSUE_EXT_CONTEXT_ROUTE = "/secure/issue/ext/context"
EXT_CONTEXT_TIMEOUT_SECONDS = 10.0

MODE_PREPARE = "prepare"
MODE_STORE = "store"
ACTION_KIND_DECIDE = "decide"

#: prepare 回包字段。
REPLY_ACCEPT = "accept"
REPLY_CLIENT_REF = "client_ref"
REPLY_BASE_CONTEXT_REF = "base_context_ref"
REPLY_LAST_MESSAGE_ID = "last_message_id"

SCHEMA_V1 = "agent_context.v1"
B_SCHEMA = "schema"
B_CONTEXT_THREAD_KEY = "context_thread_key"
B_BASE_CONTEXT_REF = "base_context_ref"
B_UPTO_SEGMENT = "upto_segment"
B_MODEL = "model"
B_MESSAGES = "messages"
B_TOOL_CALLS = "tool_calls"
B_REDACTION = "redaction"
B_TRUNCATED = "truncated"
B_ORIGINAL_BYTES = "original_bytes"
B_TRUNCATION = "truncation"

#: 消息 / 工具调用条目的字段。
M_SEQ = "seq"
M_ROLE = "role"
M_MESSAGE_ID = "message_id"
M_TEXT = "text"
M_ATTACHMENTS = "attachments"
M_TRUNCATED = "truncated"
TC_TOOL_NAME = "tool_name"
TC_ARGS_JSON = "args_json"
TC_RESULT_TEXT = "result_text"
A_NAME = "name"
A_SIZE = "size"
A_SHA256 = "sha256"
R_RULES = "rules"
R_TOTAL = "total"
T_DROPPED_MESSAGES = "dropped_messages"
T_DROPPED_BYTES = "dropped_bytes"
T_PER_ITEM_TRUNCATED = "per_item_truncated"

ROLE_USER = "user"
ROLE_ASSISTANT = "assistant"
ROLE_CARD = "card"
#: LangChain 消息 ``type`` → 包里的 role；``tool`` 归到 tool_calls，其余（system 等）不进包。
LC_TYPE_HUMAN = "human"
LC_TYPE_AI = "ai"
LC_TYPE_TOOL = "tool"
ROLE_OF_LC_TYPE = {LC_TYPE_HUMAN: ROLE_USER, LC_TYPE_AI: ROLE_ASSISTANT}
#: 凭据规则（``redact_credentials``）在 ``redaction.rules`` 里的键。
RULE_CREDENTIAL = "credential"
#: 没有 message.id 时按在会话里的位置编号。
MESSAGE_ID_FALLBACK_PREFIX = "#"

#: 单条工具结果 64 KiB、单条消息 256 KiB（UTF-8 字节）；sidecar 先把整包压到 1 MiB 以内再交宿主
#: （宿主还会按同一规则校验、再截一次）。
TOOL_RESULT_MAX_BYTES = 64 * 1024
MESSAGE_MAX_BYTES = 256 * 1024
BUNDLE_MAX_BYTES = 1024 * 1024
#: 给截断记录的数字变长留的余量（与宿主 ``META_RESERVE_BYTES`` 同值）。
BUNDLE_META_RESERVE_BYTES = 256
TRUNCATED_SUFFIX = "…[truncated]"
TEXT_ENCODING = "utf-8"

#: 内容块里的文本类型与附件名字段。
BLOCK_TYPE = "type"
BLOCK_TYPE_TEXT = "text"
BLOCK_TEXT = "text"
BLOCK_NAME_KEYS = ("name", "filename", "file_name")
BLOCK_DATA_KEYS = ("data", "base64", "url", "image_url", "file_id")

#: 出卡那一轮的卡片条目里记的决定字段。
CARD_FIELDS = ("action", "decision", "intake_id", "issue_id", "reason")
