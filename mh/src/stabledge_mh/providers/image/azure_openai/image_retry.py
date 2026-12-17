"""Bounded retry helper for Azure OpenAI image REST calls.

Migrated from ``azure_openai_backend/app/gateways/_image_retry.py``.

Retry and timeout policy lives in the provider-neutral
:mod:`app.providers.image.image_call_timeout` module (0.4.5); this
helper only shapes the Azure POST payload and delegates:

* Retry on transient HTTP statuses ``{429, 500, 502, 503, 504}`` and on
  transport errors where the request certainly was not delivered
  (connect error / connect timeout / pool timeout).
* Transport errors where the request may have been delivered (read /
  write timeout, remote protocol error) and an expired per-call total
  budget raise ``PROVIDER_TIMEOUT`` without retrying.
* Permanent errors (auth, deployment-not-found, content filter, payload
  validation) bypass this helper and surface up via the adapter's
  response-classification path.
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

_PROVIDER_LABEL = "azure_openai"


async def post_with_retries(
    *,
    client: httpx.AsyncClient,
    url: str,
    headers: dict[str, str],
    max_retries: int,
    target_label: str,
    operation: str,
    json_body: dict[str, Any] | None = None,
    data: dict[str, str] | None = None,
    files: list[tuple[str, tuple[str, bytes, str]]] | None = None,
    total_timeout_seconds: float | None = None,
) -> httpx.Response:
    """POST to Azure with bounded retries on transient failures.

    :param client: open ``httpx.AsyncClient``; the helper does not own
        the lifecycle, so the caller is responsible for closing.
    :param url: fully-qualified Azure URL (deployment-anchored or
        full generation URL).
    :param headers: request headers; ``Api-Key`` / ``Authorization``
        are the caller's responsibility.
    :param max_retries: *additional* attempts after the first; pass
        ``max(0, settings.value)`` at the call site so misconfiguration
        does not turn into infinite retries.
    :param target_label: short label used in log lines (deployment
        name or ``<generation_url>``).
    :param operation: free-form label (``generate`` / ``edit``).
    :param json_body / data / files: mutually-exclusive payload kinds.
    :param total_timeout_seconds: hard per-attempt wall-clock budget;
        ``None`` falls back to the shared default.
    :return: the last ``httpx.Response`` (the caller's classifier turns
        non-200 responses into hub exceptions).
    :raises RetryableProviderException: when every attempt failed with a
        not-delivered transport error; the hub application service uses
        this exception to move on to the next credential.
    :raises ProviderTimeoutException: when the request may have been
        delivered (``PROVIDER_TIMEOUT``; never retried).
    """
    post_kwargs: dict[str, Any] = {"headers": headers}
    if json_body is not None:
        post_kwargs["json"] = json_body
    if data is not None:
        post_kwargs["data"] = data
    if files is not None:
        post_kwargs["files"] = files

    return await send_with_image_retries(
        send=lambda: client.post(url, **post_kwargs),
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
