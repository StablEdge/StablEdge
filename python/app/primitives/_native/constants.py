"""自研原语的常量。取值与 langchain_core 1.7 一致：它们出现在落盘的消息、消息 id 和工具 schema 里。"""

from __future__ import annotations

from typing import Final

# ---- 消息 type（se.msg/1 的 ``type`` 字段）----
TYPE_HUMAN: Final = "human"
TYPE_AI: Final = "ai"
TYPE_SYSTEM: Final = "system"
TYPE_TOOL: Final = "tool"
TYPE_REMOVE: Final = "remove"
TYPE_CHAT: Final = "chat"
TYPE_FUNCTION: Final = "function"
TYPE_AI_CHUNK: Final = "AIMessageChunk"
TYPE_HUMAN_CHUNK: Final = "HumanMessageChunk"
TYPE_SYSTEM_CHUNK: Final = "SystemMessageChunk"
TYPE_TOOL_CHUNK: Final = "ToolMessageChunk"
TYPE_CHAT_CHUNK: Final = "ChatMessageChunk"
TYPE_FUNCTION_CHUNK: Final = "FunctionMessageChunk"

# ---- 归一时认的角色名 ----
ROLES_HUMAN: Final = frozenset({"human", "user"})
ROLES_AI: Final = frozenset({"ai", "assistant"})
# developer 角色按 system 处理。langchain 在 additional_kwargs 里另记的 developer 标记是它自己 OpenAI 客户端用的，
# 我们没有读取方，不再复刻（P-013：业务代码不带厂商名）。
ROLES_SYSTEM: Final = frozenset({"system", "developer"})

# ---- 工具调用字典的 type ----
TOOL_CALL_TYPE: Final = "tool_call"
TOOL_CALL_CHUNK_TYPE: Final = "tool_call_chunk"
INVALID_TOOL_CALL_TYPE: Final = "invalid_tool_call"

# ---- ToolMessage.status ----
STATUS_SUCCESS: Final = "success"
STATUS_ERROR: Final = "error"

# ---- 消息 id ----
#: 模型外壳给分片和最终消息的 id 前缀；完整 id 是 ``"lc_run-" + "-" + run_id``（后台压缩按 ``lc_run--`` 找本轮消息）。
LC_ID_PREFIX: Final = "lc_run-"
LC_AUTO_PREFIX: Final = "lc_"
CHUNK_POSITION_LAST: Final = "last"

# ---- 分片合并：这些键等值时不拼接 / int 值直接覆盖 ----
MERGE_KEEP_EQUAL_STR_KEYS: Final = frozenset({"id", "output_version", "model_provider"})
MERGE_OVERWRITE_INT_KEYS: Final = frozenset({"index", "created", "timestamp"})
MERGE_INDEX_KEY: Final = "index"
#: ``additional_kwargs.tool_calls``：旧式 OpenAI 工具调用，构造 AI 消息时据此补 ``tool_calls``。
LEGACY_TOOL_CALLS_KEY: Final = "tool_calls"

# ---- 工具 ----
#: 这些参数名由运行时注入，不进参数 schema。
FILTERED_ARGS: Final = ("run_manager", "callbacks")
#: 可以直接当 ToolMessage 内容的 block 类型。
TOOL_MESSAGE_BLOCK_TYPES: Final = (
    "text",
    "image_url",
    "image",
    "json",
    "search_result",
    "custom_tool_call_output",
    "document",
    "file",
)
VAR_ARGS_FIELD: Final = "args"
VAR_KWARGS_FIELD: Final = "kwargs"
DUPLICATE_KWARGS_FIELD: Final = "v__duplicate_kwargs"
SELF_PARAMS: Final = frozenset({"self", "cls"})
TOOL_TYPE_FUNCTION: Final = "function"

# ---- RunnableConfig ----
DEFAULT_RECURSION_LIMIT: Final = 25
CONFIG_KEYS: Final = frozenset(
    {"tags", "metadata", "callbacks", "run_name", "max_concurrency", "recursion_limit", "configurable", "run_id"}
)
COPIABLE_CONFIG_KEYS: Final = frozenset({"tags", "metadata", "callbacks", "configurable"})
#: configurable 里这些 str 值会抄进 metadata（LC 的 ensure_config 行为）。
CONFIGURABLE_TO_METADATA_KEYS: Final = ("model", "checkpoint_ns")
