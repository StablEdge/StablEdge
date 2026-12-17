"""DeepSeek 响应 metadata / 异常 upstream_error 富化工具。

从 ``llm_adapter.py`` 拆出，集中处理 HTTP ``x-request-id`` /
``x-ds-request-id`` / usage KV Cache + reasoning tokens 等追踪与观测字段
写入 ``LlmResult.metadata`` / ``LlmStreamResult.metadata`` /
``ProviderException.upstream_error``。

文档对照：
  * DeepSeek《错误码》文档错误体 + DeepSeek《KV Cache》文档
    usage 字段约定
  * 与 ``general_messages.metadata_enrichment`` /
    ``general_completions.metadata_enrichment`` 同形（仅 header / usage 集合不同），
    便于复制 provider 后只调整 ``constants.py`` / ``usage_aliases.py`` 即可
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.providers.llm.upstream_retry_after import attach_retry_after

from .constants import (
    RESPONSE_HEADER_DEEPSEEK_REQUEST_ID,
    RESPONSE_HEADER_REQUEST_ID,
)
from .field_mapping import (
    USAGE_KEY_COMPLETION_TOKENS_DETAILS,
    first_int_by_alias,
    safe_int,
)
from .metadata_keys import (
    RESULT_METADATA_DEEPSEEK_PROMPT_CACHE_HIT_TOKENS,
    RESULT_METADATA_DEEPSEEK_PROMPT_CACHE_MISS_TOKENS,
    RESULT_METADATA_DEEPSEEK_REASONING_TOKENS,
    RESULT_METADATA_DEEPSEEK_REQUEST_ID,
    RESULT_METADATA_REQUEST_ID,
    UPSTREAM_ERROR_DEEPSEEK_REQUEST_ID_KEY,
    UPSTREAM_ERROR_REQUEST_ID_KEY,
)
from .usage_aliases import (
    DEEPSEEK_USAGE_KEY_PROMPT_CACHE_HIT_TOKENS,
    DEEPSEEK_USAGE_KEY_PROMPT_CACHE_MISS_TOKENS,
    REASONING_TOKEN_ALIASES,
)


def enrich_metadata_from_headers(
    metadata: dict[str, Any],
    headers: dict[str, str] | None,
) -> None:
    """从 HTTP 响应 header 抽取追踪字段写入 metadata（成功响应路径）。

    DeepSeek 平台诊断常用 ``x-ds-request-id``；OpenAI 兼容场景下同时尝试 ``x-request-id``。
    仅写入非空字符串字段。
    """
    if not headers:
        return
    request_id = headers.get(RESPONSE_HEADER_REQUEST_ID)
    if isinstance(request_id, str) and request_id:
        metadata[RESULT_METADATA_REQUEST_ID] = request_id
    ds_request_id = headers.get(RESPONSE_HEADER_DEEPSEEK_REQUEST_ID)
    if isinstance(ds_request_id, str) and ds_request_id:
        metadata[RESULT_METADATA_DEEPSEEK_REQUEST_ID] = ds_request_id


def enrich_metadata_from_usage(
    metadata: dict[str, Any],
    usage_payload: Any,
) -> None:
    """从非流式 ``usage`` 抽取 DeepSeek 专属字段写入 metadata。

    包含：``prompt_cache_hit_tokens`` / ``prompt_cache_miss_tokens`` /
    ``completion_tokens_details.reasoning_tokens``。仅在上游显式提供时写入。
    """
    if not isinstance(usage_payload, dict):
        return
    hit_tokens = safe_int(usage_payload.get(DEEPSEEK_USAGE_KEY_PROMPT_CACHE_HIT_TOKENS), -1)
    if hit_tokens >= 0:
        metadata[RESULT_METADATA_DEEPSEEK_PROMPT_CACHE_HIT_TOKENS] = hit_tokens
    miss_tokens = safe_int(usage_payload.get(DEEPSEEK_USAGE_KEY_PROMPT_CACHE_MISS_TOKENS), -1)
    if miss_tokens >= 0:
        metadata[RESULT_METADATA_DEEPSEEK_PROMPT_CACHE_MISS_TOKENS] = miss_tokens
    reasoning_tokens = 0
    completion_details = usage_payload.get(USAGE_KEY_COMPLETION_TOKENS_DETAILS)
    if isinstance(completion_details, dict):
        reasoning_tokens = first_int_by_alias(completion_details, REASONING_TOKEN_ALIASES)
    if reasoning_tokens > 0:
        metadata[RESULT_METADATA_DEEPSEEK_REASONING_TOKENS] = reasoning_tokens


def build_upstream_error_payload(
    body_payload: Any,
    headers: dict[str, str] | None,
) -> dict[str, Any] | None:
    """组装 ``ProviderException.upstream_error`` 字典。

    - 优先包含错误 body（保留 ``error.type`` / ``error.message`` 等字段）。
    - 始终尝试附加 HTTP ``x-request-id`` 与 ``x-ds-request-id`` header（DeepSeek
      错误 body 内不含 request_id，header 是排查链路问题的权威信源）。

    body / header 均为空时返回 ``None``，避免污染异常上下文。
    """
    base: dict[str, Any] = {}
    if isinstance(body_payload, dict):
        base.update(body_payload)
    if headers:
        request_id = headers.get(RESPONSE_HEADER_REQUEST_ID)
        if isinstance(request_id, str) and request_id:
            base[UPSTREAM_ERROR_REQUEST_ID_KEY] = request_id
        ds_request_id = headers.get(RESPONSE_HEADER_DEEPSEEK_REQUEST_ID)
        if isinstance(ds_request_id, str) and ds_request_id:
            base[UPSTREAM_ERROR_DEEPSEEK_REQUEST_ID_KEY] = ds_request_id
    attach_retry_after(base, headers)
    return base or None
