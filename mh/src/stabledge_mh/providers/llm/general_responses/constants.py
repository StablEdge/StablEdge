"""OpenAI Responses API HTTP / 请求 / 响应字段常量。

本文件是常量稳定入口：除自身定义少量 wire 字段名外，主要从
``metadata_keys`` / ``sse_constants`` re-export 全套常量，便于依赖方（adapter /
parser / converter）只 import ``constants`` 一个入口。

> 行数说明（超过 LLM 工程化规范 §2.1 约束 150 行的原因）：
>   * 本文件 100% 为常量与 re-export，无运行时分支与逻辑；
>   * OpenAI Responses 协议字段（HTTP / req / status / stream / metadata 几大类）
>     合并起来约 ~155 行，按"单一入口稳定"原则保留单文件；
>   * 真正的常量已经按主题拆到 ``metadata_keys.py`` (~36 行) /
>     ``sse_constants.py`` (~60 行)，本文件只做对外稳定 re-export。

流事件常量见 ``sse_constants``。
"""

from .metadata_keys import (  # noqa: F401 — re-export 给依赖方稳定入口
    RESULT_METADATA_INCOMPLETE_REASON,
    RESULT_METADATA_OPENAI_ORG,
    RESULT_METADATA_REQUEST_ID,
    RESULT_METADATA_STATUS,
    STREAM_METADATA_IGNORED_FIELDS,
    STREAM_METADATA_INCOMPLETE_REASON,
    STREAM_METADATA_OPENAI_ORG,
    STREAM_METADATA_REQUEST_ID,
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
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
    SSE_EVENT_CONTENT_PART_ADDED,
    SSE_EVENT_CONTENT_PART_DONE,
    SSE_EVENT_ERROR,
    SSE_EVENT_FUNCTION_CALL_ARG_DELTA,
    SSE_EVENT_FUNCTION_CALL_ARG_DONE,
    SSE_EVENT_OUTPUT_ITEM_ADDED,
    SSE_EVENT_OUTPUT_ITEM_DONE,
    SSE_EVENT_OUTPUT_TEXT_DELTA,
    SSE_EVENT_OUTPUT_TEXT_DONE,
    SSE_EVENT_REASONING_SUMMARY_DELTA,
    SSE_EVENT_REASONING_SUMMARY_DONE,
    SSE_EVENT_REASONING_SUMMARY_PART_ADDED,
    SSE_EVENT_REFUSAL_DELTA,
    SSE_EVENT_REFUSAL_DONE,
    SSE_EVENT_RESPONSE_COMPLETED,
    SSE_EVENT_RESPONSE_CREATED,
    SSE_EVENT_RESPONSE_FAILED,
    SSE_EVENT_RESPONSE_IN_PROGRESS,
    SSE_EVENT_RESPONSE_INCOMPLETE,
    SSE_FIELD_COMMENT,
    SSE_FIELD_DATA,
    SSE_FIELD_EVENT,
    SSE_INTERNAL_DONE_KEY,
    SSE_INTERNAL_INVALID_JSON_KEY,
    SSE_INTERNAL_NON_DICT_KEY,
)

# HTTP / 协议
RESPONSES_API_PATH = "/v1/responses"
DEFAULT_MAX_OUTPUT_TOKENS = 4096
ADAPTER_KEY_GENERAL_RESPONSES = "general_responses"

# Header
HEADER_CONTENT_TYPE = "content-type"
HEADER_ACCEPT = "accept"
HEADER_AUTHORIZATION = "authorization"
HEADER_AZURE_API_KEY = "api-key"
CONTENT_TYPE_JSON = "application/json"
ACCEPT_JSON = "application/json"
ACCEPT_SSE = "text/event-stream"
AUTHORIZATION_BEARER_PREFIX = "Bearer "

# extra_config auth_style 枚举值
AUTH_STYLE_AZURE_API_KEY = "azure_api_key"

# Response Header（OpenAI 在所有响应中都返回 ``x-request-id`` 与 ``openai-organization``）。
# 与 ``general_completions/constants.py`` 同名以便 metadata_enrichment 共享逻辑。
RESPONSE_HEADER_REQUEST_ID = "x-request-id"
RESPONSE_HEADER_OPENAI_ORG_ID = "openai-organization"
RESPONSE_HEADER_OPENAI_PROCESSING_MS = "openai-processing-ms"

# Request payload keys
REQ_KEY_MODEL = "model"
REQ_KEY_INPUT = "input"
REQ_KEY_INSTRUCTIONS = "instructions"
REQ_KEY_PREVIOUS_RESPONSE_ID = "previous_response_id"
REQ_KEY_REASONING = "reasoning"
REQ_KEY_TOOLS = "tools"
REQ_KEY_TOOL_CHOICE = "tool_choice"
REQ_KEY_STREAM = "stream"
REQ_KEY_TEMPERATURE = "temperature"
REQ_KEY_TOP_P = "top_p"
REQ_KEY_MAX_OUTPUT_TOKENS = "max_output_tokens"
REQ_KEY_RESPONSE_FORMAT = "response_format"
REQ_KEY_METADATA = "metadata"
REQ_KEY_STORE = "store"
REQ_KEY_SEED = "seed"
REQ_KEY_PARALLEL_TOOL_CALLS = "parallel_tool_calls"

# Reasoning 字段
# v2 (2026-05-25): 5-tier ladder aligned with Anthropic adaptive thinking
# docs + the OpenAI Reasoning models guide. ``REASONING_EFFORT_NONE`` is
# the OpenAI-only "disabled" slot used when the unified
# ``thinking={"type":"disabled"}`` reaches the Responses builder; gpt-5.5
# and the gpt-5.1+ series accept it. ``REASONING_EFFORT_MAX`` is a pure
# Anthropic concept that downgrades to ``high`` for OpenAI; carried here
# so the API schema layer can validate the 5-tier enum end-to-end.
REASONING_EFFORT_NONE = "none"
REASONING_EFFORT_LOW = "low"
REASONING_EFFORT_MEDIUM = "medium"
REASONING_EFFORT_HIGH = "high"
REASONING_EFFORT_MAX = "max"
REASONING_EFFORT_XHIGH = "xhigh"
REASONING_SUMMARY_AUTO = "auto"
REASONING_KEY_EFFORT = "effort"
REASONING_KEY_SUMMARY = "summary"

# Output / Input item types
OUTPUT_ITEM_TYPE_MESSAGE = "message"
OUTPUT_ITEM_TYPE_FUNCTION_CALL = "function_call"
OUTPUT_ITEM_TYPE_REASONING = "reasoning"
OUTPUT_ITEM_TYPE_FILE_SEARCH = "file_search_call"
OUTPUT_ITEM_TYPE_IMAGE_GENERATION = "image_generation_call"
OUTPUT_ITEM_TYPE_WEB_SEARCH = "web_search_call"
OUTPUT_ITEM_TYPE_MCP = "mcp_call"

OUTPUT_CONTENT_TYPE_TEXT = "output_text"
OUTPUT_CONTENT_TYPE_REFUSAL = "refusal"
OUTPUT_CONTENT_TYPE_SUMMARY_TEXT = "summary_text"

INPUT_CONTENT_TYPE_TEXT = "input_text"
INPUT_CONTENT_TYPE_IMAGE = "input_image"
INPUT_CONTENT_TYPE_FILE = "input_file"
INPUT_ITEM_TYPE_FUNCTION_CALL = "function_call"
INPUT_ITEM_TYPE_FUNCTION_CALL_OUTPUT = "function_call_output"

# Roles / tool kinds
ROLE_USER = "user"
ROLE_ASSISTANT = "assistant"
ROLE_SYSTEM = "system"
ROLE_DEVELOPER = "developer"

TOOL_TYPE_FUNCTION = "function"
TOOL_CHOICE_AUTO = "auto"
TOOL_CHOICE_REQUIRED = "required"
TOOL_CHOICE_NONE = "none"

# Status / stop reasons
RESPONSE_STATUS_COMPLETED = "completed"
RESPONSE_STATUS_IN_PROGRESS = "in_progress"
RESPONSE_STATUS_FAILED = "failed"
RESPONSE_STATUS_INCOMPLETE = "incomplete"
RESPONSE_STATUS_CANCELLED = "cancelled"

INCOMPLETE_REASON_MAX_OUTPUT_TOKENS = "max_output_tokens"
INCOMPLETE_REASON_CONTENT_FILTER = "content_filter"

ANTHROPIC_STOP_REASON_END_TURN = "end_turn"
ANTHROPIC_STOP_REASON_MAX_TOKENS = "max_tokens"
ANTHROPIC_STOP_REASON_TOOL_USE = "tool_use"
ANTHROPIC_STOP_REASON_REFUSAL = "refusal"

ANTHROPIC_CONTENT_TEXT = "text"
ANTHROPIC_CONTENT_THINKING = "thinking"
ANTHROPIC_CONTENT_TOOL_USE = "tool_use"
ANTHROPIC_CONTENT_TOOL_RESULT = "tool_result"
ANTHROPIC_CONTENT_IMAGE = "image"
ANTHROPIC_CONTENT_DOCUMENT = "document"

# Adapter / parser 默认值
DEFAULT_ROLE_ASSISTANT = "assistant"
DEFAULT_MESSAGE_TYPE = "message"
RAW_USAGE_KEY_TOTAL_TOKENS = "total_tokens"
