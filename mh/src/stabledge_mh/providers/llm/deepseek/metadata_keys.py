"""DeepSeek 流 / 响应元数据与异常 ``upstream_error`` 字段键命名常量。

与 ``general_completions/metadata_keys.py`` 同形；DeepSeek 在 OpenAI 兼容协议
基础上额外暴露 KV Cache usage (``prompt_cache_hit_tokens`` /
``prompt_cache_miss_tokens``) 与 ``completion_tokens_details.reasoning_tokens``，
通过本模块统一映射到 ``deepseek_*`` 前缀字段，避免与跨 provider 字段命名冲突。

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
STREAM_METADATA_DEEPSEEK_REQUEST_ID = "deepseek_request_id"
# KV Cache 观测字段（DeepSeek《KV Cache》文档）。usage 来源于上游
# 尾 chunk 的 ``usage``；本仓库在 message_delta 携带 usage 时同步写入 metadata，
# 便于 sink / 计费链路在不解析 usage 子结构的情况下读取。
STREAM_METADATA_DEEPSEEK_PROMPT_CACHE_HIT_TOKENS = "deepseek_prompt_cache_hit_tokens"
STREAM_METADATA_DEEPSEEK_PROMPT_CACHE_MISS_TOKENS = "deepseek_prompt_cache_miss_tokens"
STREAM_METADATA_DEEPSEEK_REASONING_TOKENS = "deepseek_reasoning_tokens"

# 内部流式状态值（区别于上游 ``finish_reason`` 字面量）。
STREAM_STATUS_IN_PROGRESS = "in_progress"
STREAM_STATUS_COMPLETED = "completed"

# ---------------------------------------------------------------------------
# 非流式 ``LlmResult.metadata`` 键
# ---------------------------------------------------------------------------
RESULT_METADATA_REQUEST_ID = "request_id"
RESULT_METADATA_FINISH_REASON = "finish_reason"
RESULT_METADATA_SYSTEM_FINGERPRINT = "system_fingerprint"
RESULT_METADATA_DEEPSEEK_REQUEST_ID = "deepseek_request_id"
RESULT_METADATA_DEEPSEEK_PROMPT_CACHE_HIT_TOKENS = "deepseek_prompt_cache_hit_tokens"
RESULT_METADATA_DEEPSEEK_PROMPT_CACHE_MISS_TOKENS = "deepseek_prompt_cache_miss_tokens"
RESULT_METADATA_DEEPSEEK_REASONING_TOKENS = "deepseek_reasoning_tokens"

# ---------------------------------------------------------------------------
# 异常 ``upstream_error`` 中保留的字段键
# ---------------------------------------------------------------------------
UPSTREAM_ERROR_REQUEST_ID_KEY = "request_id"
UPSTREAM_ERROR_DEEPSEEK_REQUEST_ID_KEY = "deepseek_request_id"
