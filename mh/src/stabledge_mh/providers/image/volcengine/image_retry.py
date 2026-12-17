"""Bounded retry helper for Volcengine Ark image REST calls.

Retry and timeout policy lives in the provider-neutral
:mod:`app.providers.image.image_call_timeout` module (0.4.5); this
helper only shapes the POST payload and delegates:

* Retry on transient HTTP statuses ``{429, 500, 502, 503, 504}`` and on
  transport errors where the request certainly was not delivered.
* Transport errors where the request may have been delivered and an
  expired per-call total budget raise ``PROVIDER_TIMEOUT`` without
  retrying.
"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx

from stabledge_mh.providers.image.image_call_timeout import (
    BASE_DELAY_SEC,
    MAX_DELAY_SEC,
    RETRYABLE_STATUS_CODES,
    ImageCallLabels,
    resolve_call_timeout_seconds,
    send_with_image_retries,
)

_PROVIDER_LABEL = "volcengine"


async def post_with_retries(
    *,
    client: httpx.AsyncClient,
    url: str,
    headers: dict[str, str],
    json_body: dict[str, Any],
    max_retries: int,
    target_label: str,
    operation: str,
    total_timeout_seconds: float | None = None,
) -> httpx.Response:
    """POST to Volcengine with bounded retries on transient failures.

    :param client: open ``httpx.AsyncClient``; the helper does not own
        the lifecycle, so the caller is responsible for closing.
    :param url: fully-qualified Volcengine URL
        (``<base>/api/v3/images/generations``).
    :param headers: request headers; ``Authorization`` is the caller's
        responsibility.
    :param json_body: JSON body produced by
        :func:`build_generation_body`.
    :param max_retries: *additional* attempts after the first; pass
        ``max(0, settings.value)`` at the call site so misconfiguration
        does not turn into infinite retries.
    :param target_label: short label used in log lines (typically the
        ``provider_model`` / ``model_id``).
    :param operation: free-form label (``generate`` / ``edit``).
    :param total_timeout_seconds: hard per-attempt wall-clock budget;
        ``None`` falls back to the shared default.
    :return: the last ``httpx.Response`` (the caller's classifier turns
        non-200 responses into hub exceptions).
    :raises RetryableProviderException: when every attempt failed with a
        not-delivered transport error.
    :raises ProviderTimeoutException: when the request may have been
        delivered (``PROVIDER_TIMEOUT``; never retried).
    """
    return await send_with_image_retries(
        send=lambda: client.post(url, headers=headers, json=json_body),
        max_retries=max_retries,
        total_timeout_seconds=resolve_call_timeout_seconds(total_timeout_seconds),
        labels=ImageCallLabels(
            provider_label=_PROVIDER_LABEL,
            operation=operation,
            target_label=target_label,
        ),
        sleep=asyncio.sleep,
    )


__all__ = [
    "BASE_DELAY_SEC",
    "MAX_DELAY_SEC",
    "RETRYABLE_STATUS_CODES",
    "post_with_retries",
]
