"""Google ADC / API Key token management for Vertex AI calls.

Two auth modes:
  1. ADC mode: ``google.auth.default()`` with ``GOOGLE_APPLICATION_CREDENTIALS``
  2. API-Key mode: static ``X-Goog-Api-Key`` header via ``build_api_key_headers()``
"""

from __future__ import annotations

import time
from collections.abc import Mapping

import httpx


def build_api_key_headers(*, api_key: str) -> dict[str, str]:
    """Build headers for API-Key auth mode.

    Google Vertex AI accepts ``X-Goog-Api-Key`` as an alternative to
    OAuth2 Bearer token.  Use this when the caller has a Google API key
    instead of a service-account JSON / ADC.
    """
    return {
        "X-Goog-Api-Key": api_key,
        "Content-Type": "application/json",
    }


class GoogleAdcAuth:
    """Manage Google Application Default Credentials token lifecycle.

    生产环境：GOOGLE_APPLICATION_CREDENTIALS 指向服务账号 JSON
    本地开发：gcloud auth application-default login
    依赖：pip install google-auth
    """

    def __init__(self) -> None:
        self._token: str | None = None
        self._expires_at: float = 0

    async def get_token(self) -> str:
        """返回有效 Bearer token，缓存中未过期则直接返回。"""
        now = time.time()
        if self._token and now < self._expires_at - 60:
            return self._token

        import google.auth
        import google.auth.transport.requests

        credentials, _ = google.auth.default(
            scopes=["https://www.googleapis.com/auth/cloud-platform"]
        )
        request = google.auth.transport.requests.Request()
        credentials.refresh(request)
        token: str | None = credentials.token
        if token is None:
            raise RuntimeError(
                "google.auth returned None token — check GOOGLE_APPLICATION_CREDENTIALS"
            )
        self._token = token
        if hasattr(credentials, "expiry") and credentials.expiry is not None:
            self._expires_at = credentials.expiry.timestamp()
        else:
            self._expires_at = time.time() + 3600
        return self._token

    async def refresh_if_needed(self, response: httpx.Response) -> bool:
        """遇到 401 时清除缓存并刷新 token。返回是否已刷新。"""
        if response.status_code != 401:
            return False
        self._token = None
        self._expires_at = 0
        await self.get_token()
        return True


def build_headers(
    *,
    credential_extra: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Build auth headers from credential extra_config.

    Reads ``auth_mode`` from extra_config:
      - ``"api_key"`` → returns ``X-Goog-Api-Key`` headers
      - ``"adc"`` or missing → returns empty dict (adapter calls GoogleAdcAuth)
    """
    if credential_extra is None:
        return {}
    auth_mode = credential_extra.get("auth_mode", "adc")
    api_key = credential_extra.get("api_key", "")
    if auth_mode == "api_key" and api_key:
        return build_api_key_headers(api_key=api_key)
    return {}


__all__ = ["GoogleAdcAuth", "build_api_key_headers", "build_headers"]
