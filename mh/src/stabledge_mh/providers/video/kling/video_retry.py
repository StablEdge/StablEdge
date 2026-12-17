"""HTTP retry helpers for Kling API calls.

Kling uses Bearer token (static API Key) — no JWT refresh needed.
Same pattern as Seedance retry.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import httpx

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.providers.video.kling.video_error_mapping import (
    map_kling_response_to_exception,
)


async def post_with_retries(
    *,
    client: httpx.AsyncClient,
    url: str,
    headers: Mapping[str, str],
    json_body: dict[str, Any],
    max_retries: int = 1,
) -> httpx.Response:
    return await _request_with_retries(
        client=client,
        method="POST",
        url=url,
        headers=headers,
        json_body=json_body,
        max_retries=max_retries,
    )


async def get_with_retries(
    *,
    client: httpx.AsyncClient,
    url: str,
    headers: Mapping[str, str],
    max_retries: int = 1,
) -> httpx.Response:
    return await _request_with_retries(
        client=client,
        method="GET",
        url=url,
        headers=headers,
        json_body=None,
        max_retries=max_retries,
    )


async def _request_with_retries(
    *,
    client: httpx.AsyncClient,
    method: str,
    url: str,
    headers: Mapping[str, str],
    json_body: dict[str, Any] | None,
    max_retries: int,
) -> httpx.Response:
    attempts = max(0, max_retries) + 1
    last_retryable: RetryableProviderException | None = None

    for _attempt in range(attempts):
        try:
            response = await client.request(
                method, url, headers=dict(headers), json=json_body
            )
        except httpx.HTTPError as exc:
            last_retryable = RetryableProviderException(
                message=f"Kling HTTP request failed: {exc}",
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            )
            continue

        if response.status_code < 400:
            return response

        body = _safe_json(response)
        mapped = map_kling_response_to_exception(
            status_code=response.status_code, body=body
        )
        if isinstance(mapped, RetryableProviderException):
            last_retryable = mapped
            continue
        raise mapped

    if last_retryable is not None:
        raise last_retryable
    raise RetryableProviderException(
        message="Kling HTTP request failed without response",
        code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
    )


def _safe_json(response: httpx.Response) -> dict[str, Any]:
    try:
        raw = response.json()
    except Exception:  # noqa: BLE001
        return {}
    return raw if isinstance(raw, dict) else {}


__all__ = ["get_with_retries", "post_with_retries"]
