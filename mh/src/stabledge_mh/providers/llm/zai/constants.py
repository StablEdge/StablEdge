"""ZAI Chat Completions API HTTP / 请求 / 响应字段常量。

ZAI / 智谱 GLM 在 OpenAI Chat Completions 兼容协议（参考 ``docs/1.Openai兼容
端口.md`` "迁移到智谱AI 非常简单" / 智谱《对话补全》API 文档 schema）基础上额外
暴露以下专属字段：``thinking``（含 ``clear_thinking``） / ``reasoning_content``
/ ``request_id`` / ``user_id`` / ``do_sample`` 等。

只放跨模块共用的 wire 字段名；映射表与 finish_reason 翻译放在
``field_mapping.py``。

> 行数说明（与 deepseek / qwen 同形）：
>   * 本文件 100% 为常量与 re-export，无运行时分支与逻辑；
>   * ZAI 协议字段（HTTP / req / status / stream / metadata / ZAI 专属字段
>     几大类）合并约 ~190 行，按"单一入口稳定"原则保留单文件；
>   * 真正的常量已经按主题拆到 ``metadata_keys.py`` / ``sse_constants.py`` /
>     ``usage_aliases.py``，本文件只做对外稳定 re-export。

流事件常量见 ``sse_constants``。
"""

from .metadata_keys import (  # noqa: F401 — re-export 给依赖方稳定入口
    RESULT_METADATA_FINISH_REASON,
    RESULT_METADATA_REQUEST_ID,
    RESULT_METADATA_SYSTEM_FINGERPRINT,
    RESULT_METADATA_ZAI_REASONING_TOKENS,
    RESULT_METADATA_ZAI_REQUEST_ID,
    STREAM_METADATA_FINISH_REASON,
    STREAM_METADATA_REQUEST_ID,
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_SERVICE_TIER,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
    STREAM_METADATA_SYSTEM_FINGERPRINT,
    STREAM_METADATA_ZAI_REASONING_TOKENS,
    STREAM_METADATA_ZAI_REQUEST_ID,
    STREAM_STATUS_COMPLETED,
    STREAM_STATUS_IN_PROGRESS,
    UPSTREAM_ERROR_REQUEST_ID_KEY,
    UPSTREAM_ERROR_ZAI_REQUEST_ID_KEY,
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

# HTTP / 协议（智谱《OpenAI 兼容端口》文档 "base_url=https://open.bigmodel.cn/
# api/paas/v4/" + 智谱《对话补全》API 文档 "POST /paas/v4/chat/completions"）。
# 完整 URL 拼接策略见 ``client_factory.py``。
CHAT_COMPLETIONS_API_PATH = "/chat/completions"
DEFAULT_BASE_URL = "https://open.bigmodel.cn/api/paas/v4"
DEFAULT_MAX_TOKENS = 4096

# Header
HEADER_CONTENT_TYPE = "content-type"
HEADER_ACCEPT = "accept"
HEADER_AUTHORIZATION = "authorization"
CONTENT_TYPE_JSON = "application/json"
ACCEPT_JSON = "application/json"
ACCEPT_SSE = "text/event-stream"
AUTHORIZATION_BEARER_PREFIX = "Bearer "

# Response Header（ZAI 平台未在公开文档中固定 ``x-request-id`` header；
# 仍保留 ``x-request-id`` 以兼容 OpenAI 风格代理。``request_id`` 主要从
# 响应 body 顶层字段读取，详见 ``llm_response_parser`` / ``stream_accumulator``）。
RESPONSE_HEADER_REQUEST_ID = "x-request-id"

# Request payload keys（智谱《对话补全》API 文档 ``ChatCompletionTextRequest``
# / ``ChatThinking`` 全表 + 流式输出/工具调用示例）
REQ_KEY_MODEL = "model"
REQ_KEY_MESSAGES = "messages"
REQ_KEY_TOOLS = "tools"
REQ_KEY_TOOL_CHOICE = "tool_choice"
REQ_KEY_STREAM = "stream"
REQ_KEY_STREAM_OPTIONS = "stream_options"
REQ_KEY_TEMPERATURE = "temperature"
REQ_KEY_TOP_P = "top_p"
REQ_KEY_DO_SAMPLE = "do_sample"
# 智谱《对话补全》API 文档 ``max_tokens`` 字段使用 OpenAI 旧字段名
# ``max_tokens``，不接受 OpenAI 新版 ``max_completion_tokens``。
REQ_KEY_MAX_TOKENS = "max_tokens"
REQ_KEY_STOP = "stop"
REQ_KEY_RESPONSE_FORMAT = "response_format"
REQ_KEY_REQUEST_ID = "request_id"
REQ_KEY_USER_ID = "user_id"
REQ_KEY_REASONING_EFFORT = "reasoning_effort"
# GLM-5.2 引入的「思考强度」顶层字段（High / Max 两档，复杂编码推荐 Max）。
# 智谱 OpenAI 兼容端口通过顶层 ``thinking_effort`` 接收档位字符串（来自
# OpenAI SDK 的 ``extra_body={"thinking_effort": "max"}``）。取值由
# ``model_config.thinking_efforts[].wire`` (field=effort) 决定，运行时只在
# thinking 实际 enabled 时注入；vendor_default / disabled 不注入。
# 注意：智谱公开 API 上线后需以官方文档复核字段名与取值集合。
REQ_KEY_THINKING_EFFORT = "thinking_effort"
# ZAI 专属顶层字段。智谱《对话补全》API 文档 ``ChatThinking`` schema：
#   thinking: {"type": "enabled"|"disabled", "clear_thinking": bool}
# 注意 ``clear_thinking`` 是 ``thinking`` 对象的子字段，不能放在 body 顶层。
REQ_KEY_THINKING = "thinking"
THINKING_KEY_TYPE = "type"
THINKING_KEY_CLEAR_THINKING = "clear_thinking"
THINKING_TYPE_ENABLED = "enabled"
THINKING_TYPE_DISABLED = "disabled"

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
# ZAI 思考模式下 ``reasoning_content`` 与 ``content`` 同级；
# ``thinking.clear_thinking=false`` 时上游会在历史 turns 中保留
# ``reasoning_content``（智谱《对话补全》API 文档 ``ChatThinking.clear_thinking``
# 行：preserved thinking 必须按原顺序透传未修改的历史 reasoning_content）。
MSG_KEY_REASONING_CONTENT = "reasoning_content"

# Content block types（智谱《对话补全》API 文档 ``VisionMultimodalContentItem`` /
# ``AudioMultimodalContentItem`` 列出 image_url / video_url / file_url /
# input_audio；首版**不支持**任何多模态字段，extra_fields 会拒绝/审计）
CONTENT_TYPE_TEXT = "text"
CONTENT_TYPE_REFUSAL = "refusal"
# 多模态字段名（仅在 extra_fields 多模态拒绝/审计时识别使用，首版不参与上送）
CONTENT_TYPE_IMAGE_URL = "image_url"
CONTENT_TYPE_VIDEO_URL = "video_url"
CONTENT_TYPE_FILE_URL = "file_url"
CONTENT_TYPE_INPUT_AUDIO = "input_audio"

# Tool kinds（智谱《对话补全》API 文档 ``FunctionToolSchema`` /
# ``RetrievalToolSchema`` / ``WebSearchToolSchema`` / ``MCPToolSchema``；
# 首版只接 function tool，其余 tool type 由 extra_fields 审计/剥离）
TOOL_TYPE_FUNCTION = "function"
TOOL_TYPE_WEB_SEARCH = "web_search"
TOOL_TYPE_RETRIEVAL = "retrieval"
TOOL_TYPE_MCP = "mcp"
TOOL_KEY_FUNCTION = "function"
TOOL_KEY_TYPE = "type"
FUNCTION_KEY_NAME = "name"
FUNCTION_KEY_ARGUMENTS = "arguments"
FUNCTION_KEY_DESCRIPTION = "description"
FUNCTION_KEY_PARAMETERS = "parameters"

# 智谱《对话补全》API 文档 ``tool_choice`` 仅支持 ``"auto"``（"默认 auto 且仅
# 支持 auto"）；本仓库统一把其他取值降级为 ``auto`` + 审计标签。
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
RESPONSE_KEY_REQUEST_ID = "request_id"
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

# Runtime adapter instance keys — referenced by the runtime catalogue
# (:mod:`app.providers.llm.provider_runtime_catalog`). The values are
# the literal strings stored in
# ``ProviderAdapterRouter._adapter_instances_by_key`` and must stay in
# sync with the router wiring.
ADAPTER_KEY_ZAI_CHAT_COMPLETIONS = "zai_chat_completions"
ADAPTER_KEY_ZAI_UNIFIED = "zai_messages_unified"
