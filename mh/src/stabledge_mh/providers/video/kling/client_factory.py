"""HTTP client factory for Kling video API calls."""

from __future__ import annotations

import httpx


class KlingVideoClientFactory:
    """Build per-call ``httpx.AsyncClient`` instances."""

    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._transport = transport

    def build(self, *, timeout_seconds: int) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            timeout=httpx.Timeout(timeout_seconds),
            transport=self._transport,
        )


__all__ = ["KlingVideoClientFactory"]
