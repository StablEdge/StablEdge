"""本地模型核心（StablEdge Me）接口的协议常量。

核心是 sidecar 进程里的 MH 组件（对齐稿 v0.1 §8.1.2），只说标准形状：推理沿用 Anthropic Messages 的请求体和流事件，
失败对应 CommonResponse `{success, error_code, message, retryable?}`。早期对齐稿：`.scratch-review/me-oss/第二段对齐稿-D4D5D6-v0.2.md`。
"""

from __future__ import annotations

from typing import Final

from app.llm.proxy.constants import MAX_TOKENS_STOP_DONE as MAX_TOKENS_STOP_DONE
from app.llm.proxy.constants import STOP_REASON_MAX_TOKENS as STOP_REASON_MAX_TOKENS

# ---- 请求体字段 ----
ROLE_USER: Final = "user"
ROLE_ASSISTANT: Final = "assistant"
ROLE_SYSTEM: Final = "system"
ROLE_TOOL: Final = "tool"

BLOCK_TEXT: Final = "text"
BLOCK_IMAGE: Final = "image"
BLOCK_IMAGE_URL: Final = "image_url"
BLOCK_THINKING: Final = "thinking"
BLOCK_REDACTED_THINKING: Final = "redacted_thinking"
BLOCK_TOOL_USE: Final = "tool_use"
BLOCK_TOOL_USE_DELTA: Final = "tool_use_delta"
BLOCK_TOOL_RESULT: Final = "tool_result"

THINKING_TYPE_ENABLED: Final = "enabled"
THINKING_TYPE_DISABLED: Final = "disabled"
THINKING_TYPE_VALUES: Final = frozenset({THINKING_TYPE_ENABLED, "adaptive", THINKING_TYPE_DISABLED})
REASONING_EFFORT_VALUES: Final = frozenset({"low", "medium", "high", "max", "xhigh"})
ALLOWED_IMAGE_MEDIA: Final = frozenset({"image/jpeg", "image/png", "image/gif", "image/webp"})
FALLBACK_IMAGE_MEDIA: Final = "image/jpeg"

#: sidecar `params` 里透传给核心的采样字段（sidecar 名 → Messages 名）。
SAMPLING_PARAMS: Final[dict[str, str]] = {
    "temperature": "temperature",
    "top_p": "top_p",
    "max_tokens": "max_tokens",
    "stop": "stop_sequences",
}

# ---- 流事件 ----
EVENT_MESSAGE_START: Final = "message_start"
EVENT_MESSAGE_DELTA: Final = "message_delta"
EVENT_MESSAGE_STOP: Final = "message_stop"
EVENT_BLOCK_START: Final = "content_block_start"
EVENT_BLOCK_DELTA: Final = "content_block_delta"
EVENT_BLOCK_STOP: Final = "content_block_stop"
EVENT_PING: Final = "ping"
EVENT_ERROR: Final = "error"
EVENT_PRICING: Final = "pricing"

DELTA_TEXT: Final = "text_delta"
DELTA_THINKING: Final = "thinking_delta"
DELTA_INPUT_JSON: Final = "input_json_delta"
DELTA_SIGNATURE: Final = "signature_delta"

#: 没有参数增量的工具调用（无参工具）在收尾时补的参数。
EMPTY_TOOL_ARGS: Final = "{}"

# ---- 内部事件（sidecar `stream_events._iter_event_chunks` 吃的形状）----
INTERNAL_DELTA: Final = "delta"
INTERNAL_THINKING: Final = "thinking"
INTERNAL_DONE: Final = "done"
INTERNAL_ERROR: Final = "error"

# ---- usage（核心 Anthropic 口径 → sidecar wire 口径）----
USAGE_FIELD_MAP: Final[dict[str, str]] = {
    "input_tokens": "input_tokens",
    "output_tokens": "output_tokens",
    "cache_read_input_tokens": "cache_read_tokens",
    "cache_creation_input_tokens": "cache_creation_tokens",
    "reasoning_tokens": "reasoning_tokens",
}
USAGE_FLAGS: Final = ("input_tokens_include_cache", "output_tokens_include_reasoning")

# ---- 错误 ----
#: Key 绑定的地址未被信任：用户要去配置页信任，重试没用。
CODE_ORIGIN_NOT_TRUSTED: Final = "ORIGIN_NOT_TRUSTED"
#: 核心错误体没给 `retryable` 时（老核心）按状态码推断可重试的 HTTP 状态。
RETRYABLE_HTTP_STATUSES: Final = frozenset({429, 502, 503, 504})
#: 流内 error 帧拍平时读的子字段（`error.*` → 顶层）。
ERROR_FRAME_FIELDS: Final = (
    "message",
    "retryable",
    "internal_retried",
    "attempts",
    "upstream_error",
    "upstream_http_status",
    "request_id",
)
#: 仅用于带图请求被拒绝时的终局提示，不替代重试、切换与压缩判断的原码。
CODE_IMAGE_REQUEST_REJECTED: Final = "IMAGE_REQUEST_REJECTED"
#: Q-554 记忆维护调用的用途：只有这一种用途按宿主给的 `extra.caller`（调用编号）记用量归属，
#: 缓存 namespace 仍是 `conversation_id`。caller 只用于计量，不做鉴权。
PURPOSE_MEMORY_MAINTENANCE: Final = "memory_maintenance"
EXTRA_CALLER: Final = "caller"
#: 调用编号：1～128 字节（MH 用量查询 `conversation_id` 的长度上限），字符只许 `[A-Za-z0-9._:-]`。
MEMORY_CALLER_PATTERN: Final = r"[A-Za-z0-9._:-]{1,128}"
#: Q-554b 记忆维护带的期望配置版本（`GET /v1/config/status` 的 `active_revision`），透传成
#: `CallContext.expected_config_revision`：组件发请求前在进程内比较，不一致就不发、不记用量行。
EXTRA_EXPECTED_CONFIG_REVISION: Final = "expected_config_revision"
CONFIG_REVISION_PATTERN: Final = r"sha256:[0-9a-f]{64}"
#: 记忆维护带的上游请求数上限（宿主从单模型视图读到的 `max_upstream_attempts`），透传成
#: `CallContext.max_upstream_attempts`：组件按它和自己算出的上界取小，超出的在发出前就拒。
EXTRA_MAX_UPSTREAM_ATTEMPTS: Final = "max_upstream_attempts"
#: `error_frame.internal_retried`：核心已经在内部重试过这次失败。
FIELD_INTERNAL_RETRIED: Final = "internal_retried"
#: 流以 `stop_reason=max_tokens`（`STOP_REASON_MAX_TOKENS`，真源在 proxy.constants）结束：输出被上限截断。
#: 请求没带 `max_tokens_stop=done` 时和 DAB 同口径改发结构化错误，sidecar 据稳定标记走分块纠偏
#: （`llm_retry.classify_truncation_repairable`）；带了就照常发 done，由 sidecar 续写（P-040c）。
CODE_MAX_TOKENS_TRUNCATED: Final = "max_tokens_truncated"
MAX_TOKENS_TRUNCATED_MESSAGE: Final = (
    "max_tokens_truncated: model output hit the provider max_tokens limit "
    "(stop_reason=max_tokens); the response is truncated and must not be "
    "treated as a normal completion"
)
