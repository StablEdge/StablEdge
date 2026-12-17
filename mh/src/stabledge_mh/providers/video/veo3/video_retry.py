"""HTTP retry helpers for Veo 3 (Vertex AI) calls.

关键差异 vs Seedance：
  - 遇到 401 时自动刷新 OAuth2 token 并重试
  - get_task 也用 POST（:fetchPredictOperation 是 POST）
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import httpx

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.providers.video.veo3.video_error_mapping import (
    map_veo3_http_response_to_exception,
)


async def post_with_retries(
    *,
    client: httpx.AsyncClient,
    url: str,
    headers: Mapping[str, str],
    json_body: dict[str, Any],
    max_retries: int = 1,
    auth: "GoogleAdcAuth | None" = None,  # noqa: F821
) -> httpx.Response:
    """POST with retry + optional 401 token refresh.

    401 处理：
      第一次 401 → auth.refresh_if_needed() 刷新 token → 重试
      第二次 401 → 直接抛 NonRetryableProviderException（不再重试）
    """
    return await _request_with_retries(
        client=client,
        method="POST",
        url=url,
        headers=headers,
        json_body=json_body,
        max_retries=max_retries,
        auth=auth,
    )


async def get_with_retries(
    *,
    client: httpx.AsyncClient,
    url: str,
    headers: Mapping[str, str],
    max_retries: int = 1,
    auth: "GoogleAdcAuth | None" = None,  # noqa: F821
) -> httpx.Response:
    """GET with retry + optional 401 token refresh."""
    return await _request_with_retries(
        client=client,
        method="GET",
        url=url,
        headers=headers,
        json_body=None,
        max_retries=max_retries,
        auth=auth,
    )


async def _request_with_retries(
    *,
    client: httpx.AsyncClient,
    method: str,
    url: str,
    headers: Mapping[str, str],
    json_body: dict[str, Any] | None,
    max_retries: int,
    auth: "GoogleAdcAuth | None" = None,  # noqa: F821
) -> httpx.Response:
    attempts = max(0, max_retries) + 1
    last_retryable: RetryableProviderException | None = None
    token_refreshed = False

    for _attempt in range(attempts):
        try:
            response = await client.request(
                method, url, headers=dict(headers), json=json_body
            )
        except httpx.HTTPError as exc:
            last_retryable = RetryableProviderException(
                message=f"Veo 3 HTTP request failed: {exc}",
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            )
            continue

        # --- 401 → token 刷新 → 重试（只做一次）---
        if response.status_code == 401 and auth is not None and not token_refreshed:
            refreshed = await auth.refresh_if_needed(response)
            if refreshed:
                # 更新 headers 中的 token
                new_token = await auth.get_token()
                headers = dict(headers)
                headers["Authorization"] = f"Bearer {new_token}"
                token_refreshed = True
                continue

        if response.status_code < 400:
            return response

        body = _safe_json(response)
        mapped = map_veo3_http_response_to_exception(
            status_code=response.status_code, body=body
        )
        if isinstance(mapped, RetryableProviderException):
            last_retryable = mapped
            continue
        raise mapped

    if last_retryable is not None:
        raise last_retryable
    raise RetryableProviderException(
        message="Veo 3 HTTP request failed without response",
        code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
    )


def _safe_json(response: httpx.Response) -> dict[str, Any]:
    try:
        raw = response.json()
    except Exception:  # noqa: BLE001
        return {}
    return raw if isinstance(raw, dict) else {}


__all__ = ["get_with_retries", "post_with_retries"]
