"""DeepSeek Chat Completions API HTTP / 请求 / 响应字段常量。

DeepSeek 在 OpenAI Chat Completions 兼容协议（参考 ``docs/1.Your First API
Call.md`` 与 ``docs/Completions/`` 全集）基础上额外暴露 DeepSeek 专属字段：
``thinking`` / ``reasoning_effort`` / ``user_id`` / KV Cache usage
(``prompt_cache_hit_tokens`` / ``prompt_cache_miss_tokens``) /
``completion_tokens_details.reasoning_tokens``。

只放跨模块共用的 wire 字段名；映射表与 finish_reason 翻译放在 ``field_mapping.py``。

> 行数说明（超过 LLM 工程化规范 §2.1 约束 150 行的原因）：
>   * 本文件 100% 为常量与 re-export，无运行时分支与逻辑；
>   * DeepSeek 协议字段（HTTP / req / status / stream / metadata / DeepSeek
>     专属字段几大类）合并约 ~190 行，按"单一入口稳定"原则保留单文件；
>   * 真正的常量已经按主题拆到 ``metadata_keys.py`` / ``sse_constants.py`` /
>     ``usage_aliases.py``，本文件只做对外稳定 re-export。

流事件常量见 ``sse_constants``。
"""

from .metadata_keys import (  # noqa: F401 — re-export 给依赖方稳定入口
    RESULT_METADATA_DEEPSEEK_PROMPT_CACHE_HIT_TOKENS,
    RESULT_METADATA_DEEPSEEK_PROMPT_CACHE_MISS_TOKENS,
    RESULT_METADATA_DEEPSEEK_REASONING_TOKENS,
    RESULT_METADATA_DEEPSEEK_REQUEST_ID,
    RESULT_METADATA_FINISH_REASON,
    RESULT_METADATA_REQUEST_ID,
    RESULT_METADATA_SYSTEM_FINGERPRINT,
    STREAM_METADATA_DEEPSEEK_PROMPT_CACHE_HIT_TOKENS,
    STREAM_METADATA_DEEPSEEK_PROMPT_CACHE_MISS_TOKENS,
    STREAM_METADATA_DEEPSEEK_REASONING_TOKENS,
    STREAM_METADATA_DEEPSEEK_REQUEST_ID,
    STREAM_METADATA_FINISH_REASON,
    STREAM_METADATA_REQUEST_ID,
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_SERVICE_TIER,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
    STREAM_METADATA_SYSTEM_FINGERPRINT,
    STREAM_STATUS_COMPLETED,
    STREAM_STATUS_IN_PROGRESS,
    UPSTREAM_ERROR_DEEPSEEK_REQUEST_ID_KEY,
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

# HTTP / 协议（``docs/1.Your First API Call.md`` curl 示例）
CHAT_COMPLETIONS_API_PATH = "/chat/completions"
DEFAULT_BASE_URL = "https://api.deepseek.com"
DEFAULT_MAX_TOKENS = 4096
# DeepSeek ``tools`` 上限与 OpenAI 一致（``docs/Completions/6.Tool Calls.md`` /
# OpenAI Chat Completions wire 通用 128 上限）。具体 vendor 校验失败由上游 400
# 反馈，本仓库 builder 端预校验以缩短调用链。
MAX_TOOLS_COUNT = 128

# Header
HEADER_CONTENT_TYPE = "content-type"
HEADER_ACCEPT = "accept"
HEADER_AUTHORIZATION = "authorization"
CONTENT_TYPE_JSON = "application/json"
ACCEPT_JSON = "application/json"
ACCEPT_SSE = "text/event-stream"
AUTHORIZATION_BEARER_PREFIX = "Bearer "

# Response Header（DeepSeek 平台诊断常用 ``x-ds-request-id``；OpenAI 兼容场景下
# 同样保留 ``x-request-id`` 兜底。具体 header 集合由真实环境验证补充。）
RESPONSE_HEADER_REQUEST_ID = "x-request-id"
RESPONSE_HEADER_DEEPSEEK_REQUEST_ID = "x-ds-request-id"

# Request payload keys（``docs/1.Your First API Call.md`` +
# ``docs/Completions/1.Thinking Mode.md`` + ``docs/Completions/6.Tool Calls.md``）
REQ_KEY_MODEL = "model"
REQ_KEY_MESSAGES = "messages"
REQ_KEY_TOOLS = "tools"
REQ_KEY_TOOL_CHOICE = "tool_choice"
REQ_KEY_STREAM = "stream"
REQ_KEY_STREAM_OPTIONS = "stream_options"
REQ_KEY_TEMPERATURE = "temperature"
REQ_KEY_TOP_P = "top_p"
# DeepSeek ``docs/1.Your First API Call.md`` curl 示例使用 ``max_tokens``（OpenAI
# 旧字段名），不接受 OpenAI 新版 ``max_completion_tokens``，因此首版 builder
# 必须输出 ``max_tokens``。
REQ_KEY_MAX_TOKENS = "max_tokens"
REQ_KEY_STOP = "stop"
REQ_KEY_FREQUENCY_PENALTY = "frequency_penalty"
REQ_KEY_PRESENCE_PENALTY = "presence_penalty"
REQ_KEY_RESPONSE_FORMAT = "response_format"
REQ_KEY_SEED = "seed"
REQ_KEY_LOGPROBS = "logprobs"
REQ_KEY_TOP_LOGPROBS = "top_logprobs"
REQ_KEY_PARALLEL_TOOL_CALLS = "parallel_tool_calls"
# DeepSeek 专属顶层字段
REQ_KEY_THINKING = "thinking"
REQ_KEY_REASONING_EFFORT = "reasoning_effort"
# ``user_id`` 服务于 KV Cache / 调度隔离（DeepSeek《KV Cache》文档与
# DeepSeek 平台 Rate Limit & Isolation 章节）。透传时优先取 metadata.user_id，
# 兜底 metadata.user。
REQ_KEY_USER_ID = "user_id"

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
# DeepSeek 思考模式下 ``reasoning_content`` 与 ``content`` 同级；带 tool_calls
# 的轮次必须在后续 request 中完整回传，否则上游 400（``docs/Completions/1.Thinking
# Mode.md`` "Key Rules for reasoning_content Handling"）。
MSG_KEY_REASONING_CONTENT = "reasoning_content"
# 思考模式下，带 tool_calls 但历史里拿不到非空 reasoning 的 assistant 轮次（无 thinking
# block / thinking 为空 / 只有 redacted_thinking）回填的中性占位文本，避免上游 400
# ``The reasoning_content in the thinking mode must be passed back to the API``。
REASONING_CONTENT_PLACEHOLDER = "(reasoning not available for this turn)"

# Content block types
CONTENT_TYPE_TEXT = "text"
CONTENT_TYPE_IMAGE_URL = "image_url"
CONTENT_TYPE_REFUSAL = "refusal"

IMAGE_URL_KEY_URL = "url"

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

# response_format types（``docs/Completions/5.JSON Output.md``）。
# DeepSeek 首版只支持 ``text`` / ``json_object``，不支持 OpenAI / Moonshot 的
# ``json_schema`` 严格 schema 入口。
RESPONSE_FORMAT_TYPE_TEXT = "text"
RESPONSE_FORMAT_TYPE_JSON_OBJECT = "json_object"
RESPONSE_FORMAT_KEY_TYPE = "type"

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

# DeepSeek thinking type values（``docs/Completions/1.Thinking Mode.md``）。
# Toggle 默认 ``enabled``（不显式给 ``thinking`` 字段时上游按 enabled 处理）。
THINKING_TYPE_ENABLED = "enabled"
THINKING_TYPE_DISABLED = "disabled"
THINKING_KEY_TYPE = "type"

# DeepSeek reasoning_effort 合法字面量（思考模式下生效）。
# ``low`` / ``medium`` 在文档明确映射为 ``high``，``xhigh`` 映射为 ``max``；
# 这两条映射规则集中在 ``field_mapping.normalize_reasoning_effort``。
REASONING_EFFORT_HIGH = "high"
REASONING_EFFORT_MAX = "max"

# Runtime adapter instance keys — referenced by the runtime catalogue
# (:mod:`app.providers.llm.provider_runtime_catalog`). The values are
# the literal strings stored in
# ``ProviderAdapterRouter._adapter_instances_by_key`` and must stay in
# sync with the router wiring.
ADAPTER_KEY_DEEPSEEK_CHAT_COMPLETIONS = "deepseek_chat_completions"
ADAPTER_KEY_DEEPSEEK_UNIFIED = "deepseek_messages_unified"
