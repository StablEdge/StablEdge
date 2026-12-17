"""Azure OpenAI image REST client factory.

The hub does not use the ``openai`` SDK for image calls (deployment
via ``base_url``): keeping raw ``httpx`` lets the adapter
preserve precise error translation, retry semantics and credential
shape without coupling to SDK versions. Each call creates a fresh
``AsyncClient``; the factory only exposes the timeout configuration.

Construction is intentionally stateless so the factory can be cached at
the composition root without caching credentials or HTTP state.
"""

from __future__ import annotations

from dataclasses import dataclass

import httpx

from stabledge_mh.config.constants import DEFAULT_IMAGE_TIMEOUT_SECONDS


@dataclass(slots=True)
class AzureOpenAIClientFactory:
    """Build per-call ``httpx.AsyncClient`` instances for Azure image REST.

    :ivar default_timeout_seconds: timeout when ``RelayContext.timeout_seconds``
        is unset; matches ``Settings.azure_openai_image_request_timeout_seconds``.
    """

    default_timeout_seconds: int = DEFAULT_IMAGE_TIMEOUT_SECONDS

    def build(self, *, timeout_seconds: int | None) -> httpx.AsyncClient:
        """Construct a per-call client with explicit timeout.

        :param timeout_seconds: per-call timeout from ``RelayContext``;
            falls back to ``default_timeout_seconds`` when ``None`` or
            non-positive.
        """
        effective = (
            timeout_seconds
            if timeout_seconds and timeout_seconds > 0
            else (self.default_timeout_seconds)
        )
        return httpx.AsyncClient(timeout=httpx.Timeout(effective))
