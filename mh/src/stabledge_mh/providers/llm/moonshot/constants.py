"""Moonshot Chat Completions API HTTP / 请求 / 响应字段常量。

Moonshot 是 OpenAI Chat Completions 兼容协议（参考 ``docs/0.API 概述.md`` /
``docs/6.Chat`` 章节），但额外暴露 Kimi 专属字段：``thinking`` / ``partial`` /
``prompt_cache_key`` / ``safety_identifier`` / ``max_completion_tokens`` /
``stream_options.include_usage`` / ``response_format.json_schema`` /
``tools.function.strict``。

只放跨模块共用的 wire 字段名；映射表与 finish_reason 翻译放在 ``field_mapping.py``。

> 行数说明（超过 LLM 工程化规范 §2.1 约束 150 行的原因）：
>   * 本文件 100% 为常量与 re-export，无运行时分支与逻辑；
>   * Moonshot 协议字段（HTTP / req / status / stream / metadata / Moonshot
>     专属字段几大类）合并约 ~180 行，按"单一入口稳定"原则保留单文件；
>   * 真正的常量已经按主题拆到 ``metadata_keys.py`` (~46 行) /
>     ``sse_constants.py`` (~88 行)，本文件只做对外稳定 re-export。

流事件常量见 ``sse_constants``。
"""

from .metadata_keys import (  # noqa: F401 — re-export 给依赖方稳定入口
    RESULT_METADATA_FINISH_REASON,
    RESULT_METADATA_MOONSHOT_REQUEST_ID,
    RESULT_METADATA_MOONSHOT_TRACE_ID,
    RESULT_METADATA_REQUEST_ID,
    RESULT_METADATA_SYSTEM_FINGERPRINT,
    STREAM_METADATA_FINISH_REASON,
    STREAM_METADATA_MOONSHOT_REQUEST_ID,
    STREAM_METADATA_MOONSHOT_TRACE_ID,
    STREAM_METADATA_REQUEST_ID,
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_SERVICE_TIER,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
    STREAM_METADATA_SYSTEM_FINGERPRINT,
    STREAM_STATUS_COMPLETED,
    STREAM_STATUS_IN_PROGRESS,
    UPSTREAM_ERROR_MOONSHOT_REQUEST_ID_KEY,
    UPSTREAM_ERROR_MOONSHOT_TRACE_ID_KEY,
    UPSTREAM_ERROR_REQUEST_ID_KEY,
)
from .sse_constants import (  # noqa: F401 — re-export 给依赖方稳定入口
    DELTA_TYPE_INPUT_JSON,
    DELTA_TYPE_TEXT,
    DELTA_TYPE_THINKING,
    MSG_EVENT_CONTENT_BLOCK_DELTA,
    MSG_EVENT_CONTENT_BLOCK_START,
    MSG_EVENT_CONTENT_BLOCK_STOP,
    MSG_EVENT_ERROR,
    MSG_EVENT_MESSAGE_DELTA,
    MSG_EVENT_MESSAGE_START,
    MSG_EVENT_MESSAGE_STOP,
    SSE_DONE_SENTINEL,
    SSE_FIELD_COMMENT,
    SSE_FIELD_DATA,
    SSE_FIELD_EVENT,
    SSE_INTERNAL_DONE_KEY,
    SSE_INTERNAL_INVALID_JSON_KEY,
    SSE_INTERNAL_NON_DICT_KEY,
    SSE_INTERNAL_RAW_KEY,
    SSE_INTERNAL_RAW_TRUNCATE_BYTES,
)

# HTTP / 协议（``docs/0.API 概述.md`` / ``docs/6.Chat`` curl 示例）
CHAT_COMPLETIONS_API_PATH = "/v1/chat/completions"
DEFAULT_BASE_URL = "https://api.moonshot.cn"
DEFAULT_BASE_URL_WITH_V1 = "https://api.moonshot.cn/v1"
DEFAULT_MAX_TOKENS = 4096
KIMI_K3_REASONING_EFFORT = "max"
# K3-family models always think, pin sampling upstream, and take a top-level
# ``reasoning_effort`` instead of the K2 ``thinking`` object. Values are the
# effort tiers each model accepts; ``KIMI_K3_REASONING_EFFORT`` is the default.
KIMI_K3_FAMILY_REASONING_EFFORTS: dict[str, tuple[str, ...]] = {
    "kimi-k3": ("max",),
    "kimi-k3.1-pro": ("low", "high", "max"),
    "kimi-k3.1-pro-highspeed": ("low", "high", "max"),
}
# Moonshot ``tools`` 最多 128 个（Moonshot《Tool Use》文档）。
MAX_TOOLS_COUNT = 128

# Header
HEADER_CONTENT_TYPE = "content-type"
HEADER_ACCEPT = "accept"
HEADER_AUTHORIZATION = "authorization"
CONTENT_TYPE_JSON = "application/json"
ACCEPT_JSON = "application/json"
ACCEPT_SSE = "text/event-stream"
AUTHORIZATION_BEARER_PREFIX = "Bearer "

# Response Header（Moonshot 在响应中返回 ``Msh-Request-Id`` 与可选 ``X-Msh-Trace-Id``；
# 不保证全部模型 / 端点都返回，但出现时统一抽取注入 metadata。）
RESPONSE_HEADER_REQUEST_ID = "msh-request-id"
RESPONSE_HEADER_TRACE_ID = "x-msh-trace-id"

# Request payload keys（``docs/6.Chat`` ChatRequestBase / OpenAI 兼容字段 +
# Moonshot 专属字段 ``thinking`` / ``partial`` / ``prompt_cache_key`` /
# ``safety_identifier`` / ``max_completion_tokens`` / ``stream_options.include_usage``）
REQ_KEY_MODEL = "model"
REQ_KEY_MESSAGES = "messages"
REQ_KEY_TOOLS = "tools"
REQ_KEY_TOOL_CHOICE = "tool_choice"
REQ_KEY_STREAM = "stream"
REQ_KEY_STREAM_OPTIONS = "stream_options"
REQ_KEY_TEMPERATURE = "temperature"
REQ_KEY_TOP_P = "top_p"
REQ_KEY_N = "n"
REQ_KEY_MAX_TOKENS = "max_tokens"
REQ_KEY_MAX_COMPLETION_TOKENS = "max_completion_tokens"
REQ_KEY_STOP = "stop"
REQ_KEY_FREQUENCY_PENALTY = "frequency_penalty"
REQ_KEY_PRESENCE_PENALTY = "presence_penalty"
REQ_KEY_RESPONSE_FORMAT = "response_format"
REQ_KEY_SEED = "seed"
REQ_KEY_LOGPROBS = "logprobs"
REQ_KEY_TOP_LOGPROBS = "top_logprobs"
REQ_KEY_PARALLEL_TOOL_CALLS = "parallel_tool_calls"
# Moonshot 专属顶层字段
REQ_KEY_THINKING = "thinking"
REQ_KEY_REASONING_EFFORT = "reasoning_effort"
REQ_KEY_PROMPT_CACHE_KEY = "prompt_cache_key"
REQ_KEY_SAFETY_IDENTIFIER = "safety_identifier"

STREAM_OPTIONS_INCLUDE_USAGE_KEY = "include_usage"

# Roles / message keys
ROLE_SYSTEM = "system"
ROLE_USER = "user"
ROLE_ASSISTANT = "assistant"
ROLE_TOOL = "tool"

MSG_KEY_ROLE = "role"
MSG_KEY_CONTENT = "content"
MSG_KEY_NAME = "name"
MSG_KEY_TOOL_CALLS = "tool_calls"
MSG_KEY_TOOL_CALL_ID = "tool_call_id"
MSG_KEY_REFUSAL = "refusal"
MSG_KEY_REASONING_CONTENT = "reasoning_content"
MSG_KEY_PARTIAL = "partial"  # Moonshot Partial Mode (assistant message)

# Content block types
CONTENT_TYPE_TEXT = "text"
CONTENT_TYPE_IMAGE_URL = "image_url"
CONTENT_TYPE_VIDEO_URL = "video_url"
CONTENT_TYPE_REFUSAL = "refusal"

IMAGE_URL_KEY_URL = "url"
VIDEO_URL_KEY_URL = "url"

# Tool kinds
TOOL_TYPE_FUNCTION = "function"
TOOL_KEY_FUNCTION = "function"
TOOL_KEY_TYPE = "type"
TOOL_KEY_STRICT = "strict"
FUNCTION_KEY_NAME = "name"
FUNCTION_KEY_ARGUMENTS = "arguments"
FUNCTION_KEY_DESCRIPTION = "description"
FUNCTION_KEY_PARAMETERS = "parameters"

TOOL_CHOICE_AUTO = "auto"
TOOL_CHOICE_REQUIRED = "required"
TOOL_CHOICE_NONE = "none"

# response_format types（``docs/6.Chat`` ChatRequestBase.response_format）
RESPONSE_FORMAT_TYPE_TEXT = "text"
RESPONSE_FORMAT_TYPE_JSON_OBJECT = "json_object"
RESPONSE_FORMAT_TYPE_JSON_SCHEMA = "json_schema"
RESPONSE_FORMAT_KEY_TYPE = "type"
RESPONSE_FORMAT_KEY_JSON_SCHEMA = "json_schema"

# Response top-level keys
RESPONSE_KEY_ID = "id"
RESPONSE_KEY_OBJECT = "object"
RESPONSE_KEY_CREATED = "created"
RESPONSE_KEY_MODEL = "model"
RESPONSE_KEY_CHOICES = "choices"
RESPONSE_KEY_USAGE = "usage"
RESPONSE_KEY_SYSTEM_FINGERPRINT = "system_fingerprint"
RESPONSE_KEY_SERVICE_TIER = "service_tier"

# Choice / chunk inner keys
CHOICE_KEY_INDEX = "index"
CHOICE_KEY_DELTA = "delta"
CHOICE_KEY_MESSAGE = "message"
CHOICE_KEY_FINISH_REASON = "finish_reason"
CHOICE_KEY_LOGPROBS = "logprobs"

# Tool call structure（assistant message / streaming delta 共用）
TOOL_CALL_KEY_INDEX = "index"
TOOL_CALL_KEY_ID = "id"
TOOL_CALL_KEY_TYPE = "type"
TOOL_CALL_KEY_FUNCTION = "function"

# Adapter / parser 默认值
DEFAULT_MESSAGE_TYPE = "message"
DEFAULT_ROLE_ASSISTANT = "assistant"
DEFAULT_CHOICE_INDEX = 0

# Moonshot thinking type values（Moonshot《模型概览》文档）
THINKING_TYPE_ENABLED = "enabled"
THINKING_TYPE_DISABLED = "disabled"
THINKING_KEY_TYPE = "type"
THINKING_KEY_KEEP = "keep"  # K2.6 Preserved Thinking 字段

# Runtime adapter instance keys — referenced by the runtime catalogue
# (:mod:`app.providers.llm.provider_runtime_catalog`). The values are
# the literal strings stored in
# ``ProviderAdapterRouter._adapter_instances_by_key`` and must stay in
# sync with the router wiring.
ADAPTER_KEY_MOONSHOT_CHAT_COMPLETIONS = "moonshot_chat_completions"
ADAPTER_KEY_MOONSHOT_UNIFIED = "moonshot_messages_unified"
