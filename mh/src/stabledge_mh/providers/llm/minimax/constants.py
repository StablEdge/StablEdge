"""MiniMax Chat Completions API HTTP / 请求 / 响应字段常量。

MiniMax 在 OpenAI Chat Completions 兼容协议基础上暴露极少专属字段。
只放跨模块共用的 wire 字段名。
"""

# HTTP / 协议
CHAT_COMPLETIONS_API_PATH = "/v1/chat/completions"
RESPONSES_API_PATH = "/v1/responses"
MESSAGES_API_PATH = "/anthropic/v1/messages"
DEFAULT_BASE_URL = "https://api.minimaxi.com"
DEFAULT_MAX_TOKENS = 4096

# Header
HEADER_CONTENT_TYPE = "content-type"
HEADER_ACCEPT = "accept"
HEADER_AUTHORIZATION = "authorization"
CONTENT_TYPE_JSON = "application/json"
ACCEPT_JSON = "application/json"
AUTHORIZATION_BEARER_PREFIX = "Bearer "

# Request payload keys
REQ_KEY_MODEL = "model"
REQ_KEY_MESSAGES = "messages"
REQ_KEY_STREAM = "stream"
REQ_KEY_TEMPERATURE = "temperature"
REQ_KEY_MAX_TOKENS = "max_tokens"
REQ_KEY_TOP_P = "top_p"
REQ_KEY_STOP = "stop"
REQ_KEY_FREQUENCY_PENALTY = "frequency_penalty"
REQ_KEY_PRESENCE_PENALTY = "presence_penalty"
REQ_KEY_RESPONSE_FORMAT = "response_format"
REQ_KEY_SEED = "seed"

# Response top-level keys
RESPONSE_KEY_ID = "id"
RESPONSE_KEY_MODEL = "model"
RESPONSE_KEY_CHOICES = "choices"
RESPONSE_KEY_USAGE = "usage"
RESPONSE_KEY_SYSTEM_FINGERPRINT = "system_fingerprint"

# Choice / chunk inner keys
CHOICE_KEY_INDEX = "index"
CHOICE_KEY_MESSAGE = "message"
CHOICE_KEY_FINISH_REASON = "finish_reason"

# Request payload keys
REQ_KEY_TOOLS = "tools"
REQ_KEY_TOOL_CHOICE = "tool_choice"

# Message keys
MSG_KEY_ROLE = "role"
MSG_KEY_CONTENT = "content"
MSG_KEY_TOOL_CALLS = "tool_calls"
MSG_KEY_TOOL_CALL_ID = "tool_call_id"

# Roles
ROLE_SYSTEM = "system"
ROLE_USER = "user"
ROLE_ASSISTANT = "assistant"
ROLE_TOOL = "tool"

# Adapter / parser 默认值
DEFAULT_MESSAGE_TYPE = "message"
DEFAULT_ROLE_ASSISTANT = "assistant"
DEFAULT_CHOICE_INDEX = 0

# MiniMax 专属请求字段
REQ_KEY_THINKING = "thinking"
REQ_KEY_REASONING_SPLIT = "reasoning_split"
REQ_KEY_MASK_SENSITIVE_INFO = "mask_sensitive_info"

# MiniMax thinking type values
THINKING_KEY_TYPE = "type"
THINKING_TYPE_ADAPTIVE = "adaptive"
THINKING_TYPE_DISABLED = "disabled"

# MiniMax 响应专属字段
RESP_KEY_INPUT_SENSITIVE = "input_sensitive"
RESP_KEY_OUTPUT_SENSITIVE = "output_sensitive"
RESP_KEY_INPUT_SENSITIVE_TYPE = "input_sensitive_type"
RESP_KEY_OUTPUT_SENSITIVE_TYPE = "output_sensitive_type"
RESP_KEY_OUTPUT_SENSITIVE_INT = "output_sensitive_int"
RESP_KEY_BASE_RESP = "base_resp"

# base_resp 子字段
BASE_RESP_KEY_STATUS_CODE = "status_code"
BASE_RESP_KEY_STATUS_MSG = "status_msg"

# Usage 子字段
USAGE_KEY_TOTAL_CHARACTERS = "total_characters"

# Runtime adapter instance keys
ADAPTER_KEY_MINI_MAX_CHAT_COMPLETIONS = "minimax_chat_completions"
ADAPTER_KEY_MINI_MAX_RESPONSES = "minimax_responses"
ADAPTER_KEY_MINI_MAX_MESSAGES = "minimax_messages"

# MiniMax 多模态内容标记
# content 以此前缀开头时，其余部分为 JSON 数组，表示多模态 content list。
# 仅 MiniMax 适配器解析，不影响其他 provider。
MULTIMODAL_MARKER = "__MM__"
