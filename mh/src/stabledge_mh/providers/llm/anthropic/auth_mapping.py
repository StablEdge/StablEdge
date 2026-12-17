"""
Provider → auth-style + extra-headers mapping for Anthropic-Messages-compatible calls.

Each provider that routes through :class:`AnthropicMessagesAdapter` may require a different
``Authorization`` scheme (``x-api-key`` vs ``Bearer``) and different extra HTTP headers.
This module provides a central mapping so the client factory can build the correct
request headers without depending on the SDK's built-in defaults.

Mapping (per plan):
+----------------+----------+----------------------------+
| Provider       | Auth     | extra_headers              |
+----------------+----------+----------------------------+
| ANTHROPIC      | x_api_key| anthropic-version: 2023-06|
| DEEPSEEK       | bearer   | anthropic-version: 2023-06 |
| QWEN           | bearer   | anthropic-version: 2023-06 |
| MINIMAX        | bearer   | anthropic-version: 2023-06 |
+----------------+----------+----------------------------+

The ``auth_type`` in ``ProviderCredential`` already carries the per-key auth style
from the database (via ``anthropic_api_auth`` field).  This mapping is used only
to determine the **provider-level default** when no per-key override exists.
"""

from stabledge_mh.domain.enums.provider_enum import ProviderEnum

# Providers that use "Authorization: Bearer {api_key}"
_HEADER_BEARER: frozenset[ProviderEnum] = frozenset(
    {
        ProviderEnum.DEEPSEEK,
        ProviderEnum.QWEN,
        ProviderEnum.MINIMAX,
    }
)

# Providers that use "x-api-key: {api_key}"
_HEADER_X_API_KEY: frozenset[ProviderEnum] = frozenset(
    {
        ProviderEnum.ANTHROPIC,
    }
)

# Extra headers sent by every provider on this path
_ANTHROPIC_VERSION_HEADER: dict[str, str] = {
    "anthropic-version": "2023-06-01",
}


def is_bearer_auth(provider: ProviderEnum) -> bool:
    """
    Return ``True`` when the given provider requires ``Authorization: Bearer`` auth.

    :param provider: the provider enum to check.
    :return: ``True`` for bearer-auth providers, ``False`` for x-api-key providers.
    """
    return provider in _HEADER_BEARER


def get_extra_headers(provider: ProviderEnum) -> dict[str, str]:
    """
    Return extra HTTP headers required by the given provider.

    All providers on the Anthropic-Messages path send the ``anthropic-version``
    header.  Additional headers can be added here as needed.

    :param provider: the provider enum to check.
    :return: dict of header-name → header-value.
    """
    return dict(_ANTHROPIC_VERSION_HEADER)
