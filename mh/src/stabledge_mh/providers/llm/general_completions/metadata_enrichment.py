"""general-completions 响应 metadata / 异常 upstream_error 富化工具。

从 ``llm_adapter.py`` 拆出，集中处理 HTTP ``x-request-id`` /
``openai-organization`` 等追踪字段写入 ``LlmResult.metadata`` /
``LlmStreamResult.metadata`` / ``ProviderException.upstream_error``。

文档对照：
  * OpenAI Chat Completions wire spec：所有响应都返回 ``x-request-id``，
    Enterprise / Team plan 还会返回 ``openai-organization``
  * 与 ``general_messages.metadata_enrichment`` / ``general_responses.metadata_enrichment``
    同形（仅 header 集合不同），便于复制 provider 后只调整 ``constants.py`` 即可
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.providers.llm.upstream_retry_after import attach_retry_after

from .constants import RESPONSE_HEADER_OPENAI_ORG_ID, RESPONSE_HEADER_REQUEST_ID
from .metadata_keys import (
    RESULT_METADATA_OPENAI_ORG,
    RESULT_METADATA_REQUEST_ID,
    UPSTREAM_ERROR_OPENAI_ORG_KEY,
    UPSTREAM_ERROR_REQUEST_ID_KEY,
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
    org_id = headers.get(RESPONSE_HEADER_OPENAI_ORG_ID)
    if isinstance(org_id, str) and org_id:
        metadata[RESULT_METADATA_OPENAI_ORG] = org_id


def build_upstream_error_payload(
    body_payload: Any,
    headers: dict[str, str] | None,
) -> dict[str, Any] | None:
    """组装 ``ProviderException.upstream_error`` 字典。

    - 优先包含错误 body（保留 ``error.type`` / ``error.message`` / 可能的 ``code``）。
    - 始终尝试附加 HTTP ``x-request-id`` header（OpenAI 在所有响应中都返回该 header，
      是排查链路问题的权威信源；OpenAI 错误 body 内不包含 ``request_id``）。
    - 同样附加 ``openai-organization`` 便于跨 Enterprise / Team 组织诊断。

    body / header 均为空时返回 ``None``，避免污染异常上下文。
    """
    base: dict[str, Any] = {}
    if isinstance(body_payload, dict):
        base.update(body_payload)
    if headers:
        request_id = headers.get(RESPONSE_HEADER_REQUEST_ID)
        if isinstance(request_id, str) and request_id:
            base[UPSTREAM_ERROR_REQUEST_ID_KEY] = request_id
        org_id = headers.get(RESPONSE_HEADER_OPENAI_ORG_ID)
        if isinstance(org_id, str) and org_id:
            base[UPSTREAM_ERROR_OPENAI_ORG_KEY] = org_id
    attach_retry_after(base, headers)
    return base or None
