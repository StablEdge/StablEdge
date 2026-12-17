"""Anthropic Messages API 协议常量（基准 Provider 专用）。

本文件是 general-messages 子域的“单一真相源”。任何字面量在被多处引用前
必须先在此处声明，并禁止在业务逻辑中内联使用裸字符串。

文档：见 Anthropic《Create a Message》文档。流元数据 / 异常字段命名等非协议
常量集中在 ``metadata_keys.py``，保持本文件 ≤ 150 行的工程化约束。
"""

# ---------------------------------------------------------------------------
# HTTP / 协议
# ---------------------------------------------------------------------------
MESSAGES_API_PATH = "/v1/messages"
DEFAULT_ANTHROPIC_VERSION = "2023-06-01"

# ``None`` 时使用；``max_tokens=0`` 是合法 prompt cache prewarm 请求，禁止替换。
DEFAULT_MAX_TOKENS = 4096
ADAPTER_KEY_GENERAL_MESSAGES = "general_messages"

# ---------------------------------------------------------------------------
# Request Header
# ---------------------------------------------------------------------------
HEADER_CONTENT_TYPE = "content-type"
HEADER_ACCEPT = "accept"
HEADER_ANTHROPIC_VERSION = "anthropic-version"
HEADER_AUTHORIZATION = "authorization"
HEADER_X_API_KEY = "x-api-key"

CONTENT_TYPE_JSON = "application/json"
ACCEPT_JSON = "application/json"
ACCEPT_SSE = "text/event-stream"

AUTH_STYLE_X_API_KEY = "x_api_key"
AUTH_STYLE_BEARER = "bearer"
AUTHORIZATION_BEARER_PREFIX = "Bearer "

# ---------------------------------------------------------------------------
# Response Header（``1.API_overview.md`` §Response headers / ``3.Errors.md`` §Request ID）
# - ``request-id``：全局唯一请求 ID；所有响应（含错误）都返回，Anthropic 支持工单关键追踪字段。
# - ``anthropic-organization-id``：与所用 API key 关联的组织 ID。
# - ``x-amzn-requestid``：Claude Platform on AWS 上额外的 AWS 请求 ID（主），仅 AWS 路径出现。
# ---------------------------------------------------------------------------
RESPONSE_HEADER_REQUEST_ID = "request-id"
RESPONSE_HEADER_ANTHROPIC_ORG_ID = "anthropic-organization-id"
RESPONSE_HEADER_AWS_REQUEST_ID = "x-amzn-requestid"

# ---------------------------------------------------------------------------
# Body / Response payload keys
# ---------------------------------------------------------------------------
BODY_KEY_MODEL = "model"
BODY_KEY_MESSAGES = "messages"
BODY_KEY_MAX_TOKENS = "max_tokens"
BODY_KEY_SYSTEM = "system"
BODY_KEY_TOOLS = "tools"
BODY_KEY_TOOL_CHOICE = "tool_choice"
BODY_KEY_THINKING = "thinking"
BODY_KEY_TEMPERATURE = "temperature"
BODY_KEY_TOP_P = "top_p"
BODY_KEY_TOP_K = "top_k"
BODY_KEY_STOP_SEQUENCES = "stop_sequences"
BODY_KEY_METADATA = "metadata"
BODY_KEY_SERVICE_TIER = "service_tier"
BODY_KEY_CONTAINER = "container"
BODY_KEY_CACHE_CONTROL = "cache_control"
BODY_KEY_OUTPUT_CONFIG = "output_config"
BODY_KEY_INFERENCE_GEO = "inference_geo"
BODY_KEY_STREAM = "stream"

# ---------------------------------------------------------------------------
# Output config / adaptive thinking effort (Adaptive thinking docs §"Adaptive
# thinking with the effort parameter"). The adaptive path emits
# ``output_config.effort`` instead of ``thinking.budget_tokens`` — the
# vendor self-tunes the budget against the effort tier.
# ---------------------------------------------------------------------------
OUTPUT_CONFIG_KEY_EFFORT = "effort"

# ``thinking.type`` literals carried as constants so the adaptive
# branch in :func:`build_request` does not inline a bare string. Keep
# in lockstep with :mod:`app.providers.llm.thinking_gating`.
THINKING_TYPE_ENABLED = "enabled"
THINKING_TYPE_ADAPTIVE = "adaptive"
THINKING_TYPE_DISABLED = "disabled"

RESPONSE_KEY_ID = "id"
RESPONSE_KEY_TYPE = "type"
RESPONSE_KEY_ROLE = "role"
RESPONSE_KEY_CONTENT = "content"
RESPONSE_KEY_STOP_REASON = "stop_reason"
RESPONSE_KEY_STOP_SEQUENCE = "stop_sequence"
RESPONSE_KEY_STOP_DETAILS = "stop_details"
RESPONSE_KEY_CONTAINER = "container"
RESPONSE_KEY_USAGE = "usage"
RESPONSE_KEY_MODEL = "model"
RESPONSE_KEY_REQUEST_ID = "request_id"

USAGE_KEY_INPUT_TOKENS = "input_tokens"
USAGE_KEY_OUTPUT_TOKENS = "output_tokens"
USAGE_KEY_CACHE_CREATION_INPUT_TOKENS = "cache_creation_input_tokens"
USAGE_KEY_CACHE_READ_INPUT_TOKENS = "cache_read_input_tokens"
USAGE_KEY_SERVICE_TIER = "service_tier"

# ---------------------------------------------------------------------------
# Stop reasons / details
# ---------------------------------------------------------------------------
STOP_REASON_END_TURN = "end_turn"
STOP_REASON_MAX_TOKENS = "max_tokens"
STOP_REASON_STOP_SEQUENCE = "stop_sequence"
STOP_REASON_TOOL_USE = "tool_use"
STOP_REASON_PAUSE_TURN = "pause_turn"
STOP_REASON_REFUSAL = "refusal"

# ---------------------------------------------------------------------------
# Content block 类型（非穷举：基准层不做白名单，server_tool_use 等直接透传）
# ---------------------------------------------------------------------------
CONTENT_TYPE_TEXT = "text"
CONTENT_TYPE_THINKING = "thinking"
CONTENT_TYPE_REDACTED_THINKING = "redacted_thinking"
CONTENT_TYPE_TOOL_USE = "tool_use"
CONTENT_TYPE_TOOL_RESULT = "tool_result"
CONTENT_TYPE_IMAGE = "image"
CONTENT_TYPE_DOCUMENT = "document"

# ---------------------------------------------------------------------------
# SSE 事件类型（顶层 ``event:``）
# ---------------------------------------------------------------------------
STREAM_EVENT_MESSAGE_START = "message_start"
STREAM_EVENT_CONTENT_BLOCK_START = "content_block_start"
STREAM_EVENT_CONTENT_BLOCK_DELTA = "content_block_delta"
STREAM_EVENT_CONTENT_BLOCK_STOP = "content_block_stop"
STREAM_EVENT_MESSAGE_DELTA = "message_delta"
STREAM_EVENT_MESSAGE_STOP = "message_stop"
STREAM_EVENT_PING = "ping"
STREAM_EVENT_ERROR = "error"

# ---------------------------------------------------------------------------
# Content block delta 子类型（位于 ``content_block_delta.delta.type``）
# ---------------------------------------------------------------------------
DELTA_TYPE_TEXT = "text_delta"
DELTA_TYPE_THINKING = "thinking_delta"
DELTA_TYPE_INPUT_JSON = "input_json_delta"
DELTA_TYPE_SIGNATURE = "signature_delta"

# ---------------------------------------------------------------------------
# SSE 终止哨兵 / 内部标志
# ---------------------------------------------------------------------------
SSE_DONE_SENTINEL = "[DONE]"
SSE_FIELD_EVENT = "event:"
SSE_FIELD_DATA = "data:"
SSE_FIELD_COMMENT = ":"

SSE_INTERNAL_DONE_EVENT = "__done__"
SSE_INTERNAL_DONE_FLAG = "__sse_done__"
SSE_INTERNAL_INVALID_JSON_FLAG = "__sse_invalid_json__"
SSE_INTERNAL_NON_DICT_FLAG = "__sse_non_dict__"
SSE_INTERNAL_RAW_KEY = "raw"
SSE_INTERNAL_RAW_TRUNCATE_BYTES = 1000

# ---------------------------------------------------------------------------
# Adapter / parser 默认值
# ---------------------------------------------------------------------------
DEFAULT_MESSAGE_TYPE = "message"
DEFAULT_ROLE_ASSISTANT = "assistant"
