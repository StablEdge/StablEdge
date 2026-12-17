"""Moonshot 流 / 响应元数据与异常 ``upstream_error`` 字段键命名常量。

与 ``general_completions/metadata_keys.py`` 同形；Moonshot 在 OpenAI 兼容协议
基础上额外暴露 ``Msh-Request-Id`` / ``X-Msh-Trace-Id`` 等 vendor header（参考
Moonshot 平台诊断文档），本仓库统一映射到 ``moonshot_request_id`` /
``moonshot_trace_id`` 字段。

调用方约束：
  * ``llm_adapter.py`` 写入 ``LlmStreamResult.metadata`` / ``LlmResult.metadata`` /
    ``ProviderException.upstream_error`` 时，**必须**引用本文件中的常量。
"""

# ---------------------------------------------------------------------------
# 流元数据键（写入 ``LlmStreamResult.metadata``）
# ---------------------------------------------------------------------------
STREAM_METADATA_RESPONSE_ID = "response_id"
STREAM_METADATA_REQUEST_ID = "request_id"
STREAM_METADATA_STATUS = "status"
STREAM_METADATA_STOP_REASON = "stop_reason"
STREAM_METADATA_FINISH_REASON = "finish_reason"
STREAM_METADATA_SYSTEM_FINGERPRINT = "system_fingerprint"
STREAM_METADATA_SERVICE_TIER = "service_tier"
STREAM_METADATA_MOONSHOT_REQUEST_ID = "moonshot_request_id"
STREAM_METADATA_MOONSHOT_TRACE_ID = "moonshot_trace_id"

# 内部流式状态值（区别于上游 ``finish_reason`` 字面量）。
STREAM_STATUS_IN_PROGRESS = "in_progress"
STREAM_STATUS_COMPLETED = "completed"

# ---------------------------------------------------------------------------
# 非流式 ``LlmResult.metadata`` 键
# ---------------------------------------------------------------------------
RESULT_METADATA_REQUEST_ID = "request_id"
RESULT_METADATA_FINISH_REASON = "finish_reason"
RESULT_METADATA_SYSTEM_FINGERPRINT = "system_fingerprint"
RESULT_METADATA_MOONSHOT_REQUEST_ID = "moonshot_request_id"
RESULT_METADATA_MOONSHOT_TRACE_ID = "moonshot_trace_id"

# ---------------------------------------------------------------------------
# 异常 ``upstream_error`` 中保留的字段键
# ---------------------------------------------------------------------------
UPSTREAM_ERROR_REQUEST_ID_KEY = "request_id"
UPSTREAM_ERROR_MOONSHOT_REQUEST_ID_KEY = "moonshot_request_id"
UPSTREAM_ERROR_MOONSHOT_TRACE_ID_KEY = "moonshot_trace_id"
