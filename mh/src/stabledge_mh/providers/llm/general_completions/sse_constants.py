"""general-completions 子域 SSE 事件常量。

与 ``constants.py`` 分离，便于把"HTTP/请求/响应字段"和"流式协议事件"
两套词表独立维护，并满足 LLM 工程化规范单文件 150 行常量上限。

OpenAI Chat Completions SSE 协议（OpenAI《Audio and speech》指南 /
OpenAI《Function calling》指南章节 streaming 与 OpenAI 官方 wire format 一致）：

  * 每个 chunk 体形如::

        data: {"id":"chatcmpl-xxx","object":"chat.completion.chunk",
               "created":..,"model":"..","choices":[{"index":0,
               "delta":{...},"finish_reason":null}]}

  * 终止哨兵 ``data: [DONE]``
  * 仅在 ``stream_options.include_usage=true`` 时最后一个有 ``finish_reason`` 的
    chunk 之后会附带 ``"usage": {...}``，且 ``choices`` 为 ``[]``。
"""

# ---------------------------------------------------------------------------
# 上游 Chat Completions 协议字段（chunk 体）
# ---------------------------------------------------------------------------
CHUNK_OBJECT_TYPE = "chat.completion.chunk"
RESPONSE_OBJECT_TYPE = "chat.completion"

CHUNK_KEY_ID = "id"
CHUNK_KEY_OBJECT = "object"
CHUNK_KEY_CREATED = "created"
CHUNK_KEY_MODEL = "model"
CHUNK_KEY_CHOICES = "choices"
CHUNK_KEY_USAGE = "usage"
CHUNK_KEY_SYSTEM_FINGERPRINT = "system_fingerprint"
CHUNK_KEY_SERVICE_TIER = "service_tier"

CHOICE_KEY_INDEX = "index"
CHOICE_KEY_DELTA = "delta"
CHOICE_KEY_MESSAGE = "message"
CHOICE_KEY_FINISH_REASON = "finish_reason"
CHOICE_KEY_LOGPROBS = "logprobs"

DELTA_KEY_ROLE = "role"
DELTA_KEY_CONTENT = "content"
DELTA_KEY_TOOL_CALLS = "tool_calls"
DELTA_KEY_REASONING = "reasoning"
DELTA_KEY_REASONING_CONTENT = "reasoning_content"
DELTA_KEY_REFUSAL = "refusal"

TOOL_CALL_KEY_INDEX = "index"
TOOL_CALL_KEY_ID = "id"
TOOL_CALL_KEY_TYPE = "type"
TOOL_CALL_KEY_FUNCTION = "function"
FUNCTION_KEY_NAME = "name"
FUNCTION_KEY_ARGUMENTS = "arguments"

# ---------------------------------------------------------------------------
# Anthropic-shaped 流事件（converter 输出，向下游统一形态）
# ---------------------------------------------------------------------------
MSG_EVENT_MESSAGE_START = "message_start"
MSG_EVENT_CONTENT_BLOCK_START = "content_block_start"
MSG_EVENT_CONTENT_BLOCK_DELTA = "content_block_delta"
MSG_EVENT_CONTENT_BLOCK_STOP = "content_block_stop"
MSG_EVENT_MESSAGE_DELTA = "message_delta"
MSG_EVENT_MESSAGE_STOP = "message_stop"
MSG_EVENT_ERROR = "error"
MSG_EVENT_PING = "ping"

# Delta 子类型（位于 ``content_block_delta.delta.type``）
DELTA_TYPE_TEXT = "text_delta"
DELTA_TYPE_THINKING = "thinking_delta"
DELTA_TYPE_INPUT_JSON = "input_json_delta"

# ---------------------------------------------------------------------------
# SSE 协议字段 / 终止哨兵
# ---------------------------------------------------------------------------
SSE_DONE_SENTINEL = "[DONE]"
SSE_FIELD_EVENT = "event:"
SSE_FIELD_DATA = "data:"
SSE_FIELD_COMMENT = ":"

# 内部哨兵字段（converter 给 adapter 的信号）
SSE_INTERNAL_DONE_KEY = "__sse_done__"
SSE_INTERNAL_INVALID_JSON_KEY = "__sse_invalid_json__"
SSE_INTERNAL_NON_DICT_KEY = "__sse_non_dict__"
SSE_INTERNAL_RAW_KEY = "raw"
SSE_INTERNAL_RAW_TRUNCATE_BYTES = 1000

# upstream 自定义 done event（少数 vendor 把 ``[DONE]`` 用 ``event: done`` 标记）
SSE_DONE_EVENT = "done"

# 流元数据键（``STREAM_METADATA_*`` / ``STREAM_STATUS_*``）已迁出到 ``metadata_keys.py``，
# 由 ``constants.py`` 统一 re-export 给依赖方；本文件只保留 SSE 协议层的字面量。
