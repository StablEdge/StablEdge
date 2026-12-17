"""general-responses 流 / 响应元数据与异常 ``upstream_error`` 字段键命名常量。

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
STREAM_METADATA_STATUS = "status"
STREAM_METADATA_STOP_REASON = "stop_reason"
STREAM_METADATA_INCOMPLETE_REASON = "incomplete_reason"
STREAM_METADATA_IGNORED_FIELDS = "ignored_fields"
STREAM_METADATA_OPENAI_ORG = "openai_organization"

# ---------------------------------------------------------------------------
# 非流式 ``LlmResult.metadata`` 键
# ---------------------------------------------------------------------------
RESULT_METADATA_STATUS = "status"
RESULT_METADATA_INCOMPLETE_REASON = "incomplete_reason"
RESULT_METADATA_REQUEST_ID = "request_id"
RESULT_METADATA_OPENAI_ORG = "openai_organization"

# ---------------------------------------------------------------------------
# 异常 ``upstream_error`` 中保留的字段键
# ---------------------------------------------------------------------------
UPSTREAM_ERROR_REQUEST_ID_KEY = "request_id"
UPSTREAM_ERROR_OPENAI_ORG_KEY = "openai_organization"
