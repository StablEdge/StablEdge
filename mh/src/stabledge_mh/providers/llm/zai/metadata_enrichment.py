"""ZAI 响应 metadata / 异常 upstream_error 富化工具。

从 ``llm_adapter.py`` 拆出，集中处理 HTTP ``x-request-id`` / ZAI 响应体内
``request_id`` 等追踪字段写入 ``LlmResult.metadata`` /
``LlmStreamResult.metadata`` / ``ProviderException.upstream_error``。

文档对照：
  * 智谱《对话补全》API 文档 ``ChatCompletionResponse.request_id`` 暴露平台
    诊断 ``request_id`` —— 是首版主要的诊断信源。
  * HTTP ``x-request-id`` 在 ZAI 公开文档中没有明确定义，但保留以兼容代理。
  * 与 ``general_completions.metadata_enrichment`` 同形（仅 header 集合不同）。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.providers.llm.upstream_retry_after import attach_retry_after

from . import completions_to_messages_converter as response_converter
from .constants import RESPONSE_HEADER_REQUEST_ID
from .metadata_keys import (
    RESULT_METADATA_REQUEST_ID,
    RESULT_METADATA_ZAI_REASONING_TOKENS,
    UPSTREAM_ERROR_REQUEST_ID_KEY,
    UPSTREAM_ERROR_ZAI_REQUEST_ID_KEY,
)


def enrich_metadata_from_headers(
    metadata: dict[str, Any],
    headers: dict[str, str] | None,
) -> None:
    """从 HTTP 响应 header 抽取追踪字段写入 metadata（成功响应路径）。

    与 ``LlmStreamResult.metadata`` / ``LlmResult.metadata`` 共用 key 命名
    （见 ``metadata_keys.py``），便于下游统一处理。仅写入非空字符串字段。
    """
    if not headers:
        return
    request_id = headers.get(RESPONSE_HEADER_REQUEST_ID)
    if isinstance(request_id, str) and request_id:
        metadata[RESULT_METADATA_REQUEST_ID] = request_id


def enrich_metadata_from_usage(
    metadata: dict[str, Any],
    usage_payload: Any,
) -> None:
    """从 ZAI ``usage`` 中抽取 ``reasoning_tokens`` 暴露到 metadata。

    converter 已把 ``reasoning_tokens`` 标准化到 ``LlmUsage.reasoning_tokens``；
    本函数额外在 metadata 上注入 ``zai_reasoning_tokens``，与 stream 路径
    （``stream_accumulator.accumulate_raw_chunk``）对齐，便于上层做思考耗费审计。
    """
    merged = response_converter.usage_to_llm_usage(usage_payload)
    if merged.reasoning_tokens:
        metadata[RESULT_METADATA_ZAI_REASONING_TOKENS] = merged.reasoning_tokens


def build_upstream_error_payload(
    body_payload: Any,
    headers: dict[str, str] | None,
) -> dict[str, Any] | None:
    """组装 ``ProviderException.upstream_error`` 字典。

    - 优先包含错误 body（保留 ``error.code`` / ``error.message``）。
    - 始终尝试附加 HTTP ``x-request-id`` header；body 内 ``request_id`` 单独
      暴露为 ``zai_request_id`` 字段，便于上层日志同时看到两个层面的追踪 id。

    body / header 均为空时返回 ``None``，避免污染异常上下文。
    """
    base: dict[str, Any] = {}
    if isinstance(body_payload, dict):
        base.update(body_payload)
        body_request_id = body_payload.get("request_id")
        if isinstance(body_request_id, str) and body_request_id:
            base[UPSTREAM_ERROR_ZAI_REQUEST_ID_KEY] = body_request_id
    if headers:
        request_id = headers.get(RESPONSE_HEADER_REQUEST_ID)
        if isinstance(request_id, str) and request_id:
            base[UPSTREAM_ERROR_REQUEST_ID_KEY] = request_id
    attach_retry_after(base, headers)
    return base or None
