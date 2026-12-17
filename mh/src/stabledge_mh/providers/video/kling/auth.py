"""Kling Bearer token authentication.

Kling uses a static API Key as Bearer token:
  Authorization: Bearer {api_key}

Same pattern as Seedance — no JWT or OAuth2 needed.
"""

from __future__ import annotations

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.provider_credential import ProviderCredential


def build_headers(*, credential: ProviderCredential) -> dict[str, str]:
    """Build auth headers from credential.

    Kling API Key is used directly as Bearer token.
    """
    if not credential.api_key:
        raise NonRetryableProviderException(
            message="Kling credential is missing api_key",
            code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
        )
    return {
        "Authorization": f"Bearer {credential.api_key}",
        "Content-Type": "application/json",
    }


__all__ = ["build_headers"]
