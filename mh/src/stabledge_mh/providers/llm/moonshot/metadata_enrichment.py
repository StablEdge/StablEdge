"""Moonshot 响应 metadata / 异常 upstream_error 富化工具。

从 ``llm_adapter.py`` 拆出，集中处理 Moonshot vendor header（``Msh-Request-Id``
/ ``X-Msh-Trace-Id``）写入 ``LlmResult.metadata`` / ``LlmStreamResult.metadata``
/ ``ProviderException.upstream_error``。

文档对照：
  * Moonshot 在 OpenAI 兼容协议基础上额外暴露 ``Msh-Request-Id`` 用于排障
    （参考 Moonshot 平台诊断；具体响应头由真实环境验证补充）。
  * 与 ``general_completions.metadata_enrichment`` 同形（仅 header 集合不同），
    便于复用 sink / 计费链路。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.providers.llm.upstream_retry_after import attach_retry_after

from .constants import (
    RESPONSE_HEADER_REQUEST_ID,
    RESPONSE_HEADER_TRACE_ID,
)
from .metadata_keys import (
    RESULT_METADATA_MOONSHOT_REQUEST_ID,
    RESULT_METADATA_MOONSHOT_TRACE_ID,
    UPSTREAM_ERROR_MOONSHOT_REQUEST_ID_KEY,
    UPSTREAM_ERROR_MOONSHOT_TRACE_ID_KEY,
)


def enrich_metadata_from_headers(
    metadata: dict[str, Any],
    headers: dict[str, str] | None,
) -> None:
    """从 HTTP 响应 header 抽取追踪字段写入 metadata（成功响应路径）。"""
    if not headers:
        return
    request_id = headers.get(RESPONSE_HEADER_REQUEST_ID)
    if isinstance(request_id, str) and request_id:
        metadata[RESULT_METADATA_MOONSHOT_REQUEST_ID] = request_id
    trace_id = headers.get(RESPONSE_HEADER_TRACE_ID)
    if isinstance(trace_id, str) and trace_id:
        metadata[RESULT_METADATA_MOONSHOT_TRACE_ID] = trace_id


def build_upstream_error_payload(
    body_payload: Any,
    headers: dict[str, str] | None,
) -> dict[str, Any] | None:
    """组装 ``ProviderException.upstream_error`` 字典。

    - 优先包含错误 body（保留 ``error.type`` / ``error.message``）。
    - 始终尝试附加 Moonshot vendor header（``Msh-Request-Id`` / ``X-Msh-Trace-Id``），
      Moonshot 错误 body 内不包含 request_id。

    body / header 均为空时返回 ``None``，避免污染异常上下文。
    """
    base: dict[str, Any] = {}
    if isinstance(body_payload, dict):
        base.update(body_payload)
    if headers:
        request_id = headers.get(RESPONSE_HEADER_REQUEST_ID)
        if isinstance(request_id, str) and request_id:
            base[UPSTREAM_ERROR_MOONSHOT_REQUEST_ID_KEY] = request_id
        trace_id = headers.get(RESPONSE_HEADER_TRACE_ID)
        if isinstance(trace_id, str) and trace_id:
            base[UPSTREAM_ERROR_MOONSHOT_TRACE_ID_KEY] = trace_id
    attach_retry_after(base, headers)
    return base or None
