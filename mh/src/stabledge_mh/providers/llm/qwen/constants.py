"""Qwen Chat Completions API HTTP / 请求 / 响应字段常量。

Qwen 在 OpenAI Chat Completions 兼容协议（参考百炼《OpenAI 兼容 - Chat》文档
"中国大陆（北京）" / 国际站 / 美西 / 法兰克福 区域）基础上额外暴露 Qwen
专属字段：``enable_thinking`` / ``thinking_budget`` / ``preserve_thinking``
/ ``reasoning_content`` / ``cached_tokens`` 等。

只放跨模块共用的 wire 字段名；映射表与 finish_reason 翻译放在 ``field_mapping.py``。

> 行数说明（超过 LLM 工程化规范 §3.2 约束 150 行的原因，与 deepseek 同）：
>   * 本文件 100% 为常量与 re-export，无运行时分支与逻辑；
>   * Qwen 协议字段（HTTP / req / status / stream / metadata / Qwen 专属
>     字段几大类）合并约 ~190 行，按"单一入口稳定"原则保留单文件；
>   * 真正的常量已经按主题拆到 ``metadata_keys.py`` / ``sse_constants.py`` /
>     ``usage_aliases.py``，本文件只做对外稳定 re-export。

流事件常量见 ``sse_constants``。
"""

from .metadata_keys import (  # noqa: F401 — re-export 给依赖方稳定入口
    RESULT_METADATA_FINISH_REASON,
    RESULT_METADATA_QWEN_REASONING_TOKENS,
    RESULT_METADATA_QWEN_REQUEST_ID,
    RESULT_METADATA_REQUEST_ID,
    RESULT_METADATA_SYSTEM_FINGERPRINT,
    STREAM_METADATA_FINISH_REASON,
    STREAM_METADATA_QWEN_REASONING_TOKENS,
    STREAM_METADATA_QWEN_REQUEST_ID,
    STREAM_METADATA_REQUEST_ID,
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_SERVICE_TIER,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
    STREAM_METADATA_SYSTEM_FINGERPRINT,
    STREAM_STATUS_COMPLETED,
    STREAM_STATUS_IN_PROGRESS,
    UPSTREAM_ERROR_QWEN_REQUEST_ID_KEY,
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

# HTTP / 协议（百炼《OpenAI 兼容 - Chat》文档 "POST https://dashscope.aliyuncs.com/
# compatible-mode/v1/chat/completions"；DashScope OpenAI 兼容入口的 base_url 是
# ``https://dashscope.aliyuncs.com/compatible-mode/v1``，与 OpenAI 标准 base 多了
# ``/compatible-mode`` 前缀。完整 URL 拼接策略见 ``client_factory.py``）。
CHAT_COMPLETIONS_API_PATH = "/chat/completions"
DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1"
DEFAULT_MAX_TOKENS = 4096

# Header
HEADER_CONTENT_TYPE = "content-type"
HEADER_ACCEPT = "accept"
HEADER_AUTHORIZATION = "authorization"
CONTENT_TYPE_JSON = "application/json"
ACCEPT_JSON = "application/json"
ACCEPT_SSE = "text/event-stream"
AUTHORIZATION_BEARER_PREFIX = "Bearer "

# Response Header（DashScope 平台诊断常用 ``x-dashscope-request-id``；OpenAI 兼容
# 场景下保留 ``x-request-id`` 兜底。具体 header 集合由真实环境验证补充。）
RESPONSE_HEADER_REQUEST_ID = "x-request-id"
RESPONSE_HEADER_QWEN_REQUEST_ID = "x-dashscope-request-id"

# Request payload keys（百炼《OpenAI 兼容 - Chat》文档全表 + 流式输出/工具调用/
# 图像输入示例）
REQ_KEY_MODEL = "model"
REQ_KEY_MESSAGES = "messages"
REQ_KEY_TOOLS = "tools"
REQ_KEY_TOOL_CHOICE = "tool_choice"
REQ_KEY_STREAM = "stream"
REQ_KEY_STREAM_OPTIONS = "stream_options"
REQ_KEY_TEMPERATURE = "temperature"
REQ_KEY_TOP_P = "top_p"
# 百炼《OpenAI 兼容 - Chat》文档 "max_tokens" 行使用 OpenAI 旧字段名
# ``max_tokens``，不接受 OpenAI 新版 ``max_completion_tokens``，与 deepseek /
# moonshot 同形，与 ``general_completions`` 不同。
REQ_KEY_MAX_TOKENS = "max_tokens"
REQ_KEY_STOP = "stop"
REQ_KEY_FREQUENCY_PENALTY = "frequency_penalty"
REQ_KEY_PRESENCE_PENALTY = "presence_penalty"
REQ_KEY_RESPONSE_FORMAT = "response_format"
REQ_KEY_SEED = "seed"
REQ_KEY_LOGPROBS = "logprobs"
REQ_KEY_TOP_LOGPROBS = "top_logprobs"
REQ_KEY_PARALLEL_TOOL_CALLS = "parallel_tool_calls"
REQ_KEY_REASONING_EFFORT = "reasoning_effort"
# Qwen 专属顶层字段。百炼《OpenAI 兼容 - Chat》文档明确这些参数"非 OpenAI 标准
# 参数。通过 Python SDK 调用时，请放入 extra_body 对象中"。直接 HTTP 调用时
# 放在 body 顶层即可（curl 示例与 Python extra_body 等价）。
REQ_KEY_ENABLE_THINKING = "enable_thinking"
REQ_KEY_THINKING_BUDGET = "thinking_budget"
REQ_KEY_PRESERVE_THINKING = "preserve_thinking"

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
# Qwen 思考模式下 ``reasoning_content`` 与 ``content`` 同级；
# ``preserve_thinking=true`` 时历史 assistant 消息的 ``reasoning_content`` 会
# 拼接进上下文（百炼《OpenAI 兼容 - Chat》文档 "preserve_thinking" 行）。
MSG_KEY_REASONING_CONTENT = "reasoning_content"

# Content block types（百炼《OpenAI 兼容 - Chat》文档 "User Message" 行：
# image_url / input_audio / video / video_url，本仓库首版只覆盖 text +
# image_url；其余多模态延后到独立 PR）
CONTENT_TYPE_TEXT = "text"
CONTENT_TYPE_IMAGE_URL = "image_url"
CONTENT_TYPE_REFUSAL = "refusal"

IMAGE_URL_KEY_URL = "url"

# Tool kinds（百炼《OpenAI 兼容 - Chat》文档 "tools" 行：``type=function``）
TOOL_TYPE_FUNCTION = "function"
TOOL_KEY_FUNCTION = "function"
TOOL_KEY_TYPE = "type"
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

# Qwen ``enable_thinking`` 字面量（百炼《OpenAI 兼容 - Chat》文档 "enable_thinking"
# 行：``true`` / ``false``）。
THINKING_ENABLED_TRUE = True
THINKING_ENABLED_FALSE = False

# Runtime adapter instance keys — referenced by the runtime catalogue
# (:mod:`app.providers.llm.provider_runtime_catalog`). The values are
# the literal strings stored in
# ``ProviderAdapterRouter._adapter_instances_by_key`` and must stay in
# sync with the router wiring.
ADAPTER_KEY_QWEN_CHAT_COMPLETIONS = "qwen_chat_completions"
ADAPTER_KEY_QWEN_UNIFIED = "qwen_messages_unified"

# ---------------------------------------------------------------------------
# Effort tier → ``thinking_budget`` mapping (matrix v2 §2.5)
# ---------------------------------------------------------------------------
# Qwen does not expose an effort-tier wire field; the unified
# ``LlmRequest.reasoning_effort`` 5-tier hint translates to the
# vendor-native ``thinking_budget: int`` token allowance via this
# table. Numbers come from 百炼《OpenAI 兼容 - Chat》文档 "thinking_budget"
# row (qwen3-class default is 38_912 tokens; max documented is
# 200_000 on 32k+ context windows). The ladder is monotonic so the
# §2.5 ordering ``low < medium < high < max < xhigh`` is preserved.
QWEN_EFFORT_TO_THINKING_BUDGET: dict[str, int] = {
    "low": 1024,
    "medium": 4096,
    "high": 38912,
    "max": 81920,
    "xhigh": 200000,
}
