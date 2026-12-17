"""Qwen 流 / 响应元数据与异常 ``upstream_error`` 字段键命名常量。

与协议字面量（``constants.py``）分离的原因：
  * 协议字面量必须与上游 API 完全一致；这里是"本仓库向上游 ``RelayContext`` /
    ``LlmResult`` 暴露的字段命名"，属于内部契约。
  * 拆分后两个 constants 文件均 ≤ 150 行，满足 ``LLM工程化规范.md`` §3.2。

调用方约束：
  * ``llm_adapter.py`` 写入 ``LlmStreamResult.metadata`` / ``LlmResult.metadata`` /
    ``ProviderException.upstream_error`` 时，**必须**引用本文件中的常量。
"""

# ---------------------------------------------------------------------------
# 流元数据键（写入 ``LlmStreamResult.metadata``）
# ---------------------------------------------------------------------------
STREAM_METADATA_RESPONSE_ID = "response_id"
STREAM_METADATA_REQUEST_ID = "request_id"
STREAM_METADATA_QWEN_REQUEST_ID = "qwen_request_id"
STREAM_METADATA_STATUS = "status"
STREAM_METADATA_STOP_REASON = "stop_reason"
STREAM_METADATA_FINISH_REASON = "finish_reason"
STREAM_METADATA_SYSTEM_FINGERPRINT = "system_fingerprint"
STREAM_METADATA_SERVICE_TIER = "service_tier"
# Qwen 思考模型 usage 中的 ``completion_tokens_details.reasoning_tokens``
# 通过本键暴露给上层（百炼《OpenAI 兼容 - Chat》文档 "completion_tokens_details
# .reasoning_tokens" 行）。
STREAM_METADATA_QWEN_REASONING_TOKENS = "qwen_reasoning_tokens"

# 内部流式状态值（区别于上游 ``finish_reason`` 字面量）。
STREAM_STATUS_IN_PROGRESS = "in_progress"
STREAM_STATUS_COMPLETED = "completed"

# ---------------------------------------------------------------------------
# 非流式 ``LlmResult.metadata`` 键
# ---------------------------------------------------------------------------
RESULT_METADATA_REQUEST_ID = "request_id"
RESULT_METADATA_QWEN_REQUEST_ID = "qwen_request_id"
RESULT_METADATA_FINISH_REASON = "finish_reason"
RESULT_METADATA_SYSTEM_FINGERPRINT = "system_fingerprint"
RESULT_METADATA_QWEN_REASONING_TOKENS = "qwen_reasoning_tokens"

# ---------------------------------------------------------------------------
# 异常 ``upstream_error`` 中保留的字段键
# ---------------------------------------------------------------------------
UPSTREAM_ERROR_REQUEST_ID_KEY = "request_id"
UPSTREAM_ERROR_QWEN_REQUEST_ID_KEY = "qwen_request_id"
