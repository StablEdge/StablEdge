"""general-responses 子域 SSE 事件常量。

与 ``constants.py`` 分离，便于把“HTTP/请求/响应字段”和“流式协议事件”
两套词表独立维护，并满足 LLM 工程化规范单文件 150 行常量上限。
"""

# ---------------------------------------------------------------------------
# Responses 上游 SSE event types
# ---------------------------------------------------------------------------
SSE_EVENT_RESPONSE_CREATED = "response.created"
SSE_EVENT_RESPONSE_IN_PROGRESS = "response.in_progress"
SSE_EVENT_OUTPUT_ITEM_ADDED = "response.output_item.added"
SSE_EVENT_OUTPUT_ITEM_DONE = "response.output_item.done"
SSE_EVENT_CONTENT_PART_ADDED = "response.content_part.added"
SSE_EVENT_CONTENT_PART_DONE = "response.content_part.done"
SSE_EVENT_OUTPUT_TEXT_DELTA = "response.output_text.delta"
SSE_EVENT_OUTPUT_TEXT_DONE = "response.output_text.done"
SSE_EVENT_FUNCTION_CALL_ARG_DELTA = "response.function_call_arguments.delta"
SSE_EVENT_FUNCTION_CALL_ARG_DONE = "response.function_call_arguments.done"
SSE_EVENT_REASONING_SUMMARY_DELTA = "response.reasoning_summary_text.delta"
SSE_EVENT_REASONING_SUMMARY_DONE = "response.reasoning_summary_text.done"
SSE_EVENT_REASONING_SUMMARY_PART_ADDED = "response.reasoning_summary_part.added"
SSE_EVENT_REFUSAL_DELTA = "response.refusal.delta"
SSE_EVENT_REFUSAL_DONE = "response.refusal.done"
SSE_EVENT_RESPONSE_COMPLETED = "response.completed"
SSE_EVENT_RESPONSE_FAILED = "response.failed"
SSE_EVENT_RESPONSE_INCOMPLETE = "response.incomplete"
SSE_EVENT_ERROR = "error"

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

# 流元数据键（``STREAM_METADATA_*``）已迁出到 ``metadata_keys.py``，由 ``constants.py``
# 统一 re-export 给依赖方；本文件只保留 SSE 协议层的字面量。
