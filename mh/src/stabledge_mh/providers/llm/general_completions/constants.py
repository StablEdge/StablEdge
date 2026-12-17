"""OpenAI Chat Completions API HTTP / 请求 / 响应字段常量。

只放跨模块共用的 wire 字段名。映射表（usage 字段、finish_reason 翻译、
Anthropic stop_reason 名等）放在 ``field_mapping.py`` 作为私有常量。

> 行数说明（超过 LLM 工程化规范 §2.1 约束 150 行的原因）：
>   * 本文件 100% 为常量与 re-export，无运行时分支与逻辑；
>   * OpenAI Chat Completions 协议字段（HTTP / req / status / stream / metadata
>     几大类）合并约 ~160 行，按"单一入口稳定"原则保留单文件；
>   * 真正的常量已经按主题拆到 ``metadata_keys.py`` (~41 行) /
>     ``sse_constants.py`` (~91 行)，本文件只做对外稳定 re-export。

流事件常量见 ``sse_constants``。
"""

from .metadata_keys import (  # noqa: F401 — re-export 给依赖方稳定入口
    RESULT_METADATA_FINISH_REASON,
    RESULT_METADATA_OPENAI_ORG,
    RESULT_METADATA_REQUEST_ID,
    RESULT_METADATA_SYSTEM_FINGERPRINT,
    STREAM_METADATA_FINISH_REASON,
    STREAM_METADATA_OPENAI_ORG,
    STREAM_METADATA_REQUEST_ID,
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_SERVICE_TIER,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
    STREAM_METADATA_SYSTEM_FINGERPRINT,
    STREAM_STATUS_COMPLETED,
    STREAM_STATUS_IN_PROGRESS,
    UPSTREAM_ERROR_OPENAI_ORG_KEY,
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

# HTTP / 协议（OpenAI《Audio and speech》指南 curl 示例）
CHAT_COMPLETIONS_API_PATH = "/v1/chat/completions"
DEFAULT_MAX_TOKENS = 4096
ADAPTER_KEY_GENERAL_COMPLETIONS = "general_completions"

# Header
HEADER_CONTENT_TYPE = "content-type"
HEADER_ACCEPT = "accept"
HEADER_AUTHORIZATION = "authorization"
CONTENT_TYPE_JSON = "application/json"
ACCEPT_JSON = "application/json"
ACCEPT_SSE = "text/event-stream"
AUTHORIZATION_BEARER_PREFIX = "Bearer "

# Response Header（OpenAI 在所有响应中都返回 ``x-request-id`` 与 ``openai-organization``）
RESPONSE_HEADER_REQUEST_ID = "x-request-id"
RESPONSE_HEADER_OPENAI_ORG_ID = "openai-organization"
RESPONSE_HEADER_OPENAI_PROCESSING_MS = "openai-processing-ms"

# Request payload keys（OpenAI《Function calling》指南 messages / tools / tool_choice
# 章节 + Chat Completions wire spec）
REQ_KEY_MODEL = "model"
REQ_KEY_MESSAGES = "messages"
REQ_KEY_TOOLS = "tools"
REQ_KEY_TOOL_CHOICE = "tool_choice"
REQ_KEY_STREAM = "stream"
REQ_KEY_STREAM_OPTIONS = "stream_options"
REQ_KEY_TEMPERATURE = "temperature"
REQ_KEY_TOP_P = "top_p"
REQ_KEY_MAX_TOKENS = "max_tokens"
REQ_KEY_MAX_COMPLETION_TOKENS = "max_completion_tokens"
REQ_KEY_STOP = "stop"
REQ_KEY_FREQUENCY_PENALTY = "frequency_penalty"
REQ_KEY_PRESENCE_PENALTY = "presence_penalty"
REQ_KEY_RESPONSE_FORMAT = "response_format"
REQ_KEY_SEED = "seed"
REQ_KEY_LOGPROBS = "logprobs"
REQ_KEY_TOP_LOGPROBS = "top_logprobs"
REQ_KEY_REASONING_EFFORT = "reasoning_effort"
REQ_KEY_PARALLEL_TOOL_CALLS = "parallel_tool_calls"
REQ_KEY_METADATA = "metadata"

STREAM_OPTIONS_INCLUDE_USAGE_KEY = "include_usage"

# Roles / message keys
ROLE_SYSTEM = "system"
ROLE_DEVELOPER = "developer"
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

# Content block types（OpenAI《Images and vision》指南中以 ``input_image`` 出现的示例
# 属于 Responses 形态；Chat Completions wire 字段为 ``image_url`` —— 见
# ``messages_to_completions_converter.py``）
CONTENT_TYPE_TEXT = "text"
CONTENT_TYPE_IMAGE_URL = "image_url"
CONTENT_TYPE_INPUT_AUDIO = "input_audio"
CONTENT_TYPE_FILE = "file"
CONTENT_TYPE_REFUSAL = "refusal"

IMAGE_URL_KEY_URL = "url"
IMAGE_URL_KEY_DETAIL = "detail"
INPUT_AUDIO_KEY_DATA = "data"
INPUT_AUDIO_KEY_FORMAT = "format"

# Tool kinds（OpenAI《Function calling》指南：``type`` 固定为 ``function``）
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
