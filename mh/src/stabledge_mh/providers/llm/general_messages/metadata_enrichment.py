"""general-messages 响应 metadata / 异常 upstream_error 富化工具。

从 ``llm_adapter.py`` 拆出，集中处理 HTTP ``request-id`` /
``anthropic-organization-id`` / ``x-amzn-requestid`` 等追踪字段写入
``LlmResult.metadata`` / ``LlmStreamResult.metadata`` /
``ProviderException.upstream_error``。

文档对照：
  * Anthropic《API overview》文档 §Response headers
  * Anthropic《Errors》文档 §Request ID
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.providers.llm.upstream_retry_after import attach_retry_after

from .constants import (
    RESPONSE_HEADER_ANTHROPIC_ORG_ID,
    RESPONSE_HEADER_AWS_REQUEST_ID,
    RESPONSE_HEADER_REQUEST_ID,
)
from .metadata_keys import (
    RESULT_METADATA_ANTHROPIC_ORG_ID,
    RESULT_METADATA_AWS_REQUEST_ID,
    RESULT_METADATA_REQUEST_ID,
    UPSTREAM_ERROR_ANTHROPIC_ORG_ID_KEY,
    UPSTREAM_ERROR_AWS_REQUEST_ID_KEY,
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
    org_id = headers.get(RESPONSE_HEADER_ANTHROPIC_ORG_ID)
    if isinstance(org_id, str) and org_id:
        metadata[RESULT_METADATA_ANTHROPIC_ORG_ID] = org_id
    aws_request_id = headers.get(RESPONSE_HEADER_AWS_REQUEST_ID)
    if isinstance(aws_request_id, str) and aws_request_id:
        metadata[RESULT_METADATA_AWS_REQUEST_ID] = aws_request_id


def build_upstream_error_payload(
    body_payload: Any,
    headers: dict[str, str] | None,
) -> dict[str, Any] | None:
    """组装 ``ProviderException.upstream_error`` 字典。

    - 优先包含错误 body（保留 ``error.type`` / ``error.message`` / 可能的 ``request_id``）。
    - 始终尝试附加 HTTP ``request-id`` header（``1.API_overview.md`` §Response headers）；
      header 为权威源，body 原始 ``request_id`` 与 header 同源时直接覆盖。
    - 同样附加 ``anthropic-organization-id`` / ``x-amzn-requestid`` 便于跨组织 / 平台诊断。

    body / header 均为空时返回 ``None``，避免污染异常上下文。
    """
    base: dict[str, Any] = {}
    if isinstance(body_payload, dict):
        base.update(body_payload)
    if headers:
        request_id = headers.get(RESPONSE_HEADER_REQUEST_ID)
        if isinstance(request_id, str) and request_id:
            base[UPSTREAM_ERROR_REQUEST_ID_KEY] = request_id
        org_id = headers.get(RESPONSE_HEADER_ANTHROPIC_ORG_ID)
        if isinstance(org_id, str) and org_id:
            base[UPSTREAM_ERROR_ANTHROPIC_ORG_ID_KEY] = org_id
        aws_request_id = headers.get(RESPONSE_HEADER_AWS_REQUEST_ID)
        if isinstance(aws_request_id, str) and aws_request_id:
            base[UPSTREAM_ERROR_AWS_REQUEST_ID_KEY] = aws_request_id
    attach_retry_after(base, headers)
    return base or None
