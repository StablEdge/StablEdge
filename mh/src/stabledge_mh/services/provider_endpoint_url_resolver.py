"""Resolve provider base URLs for endpoint-specific upstream APIs."""

from __future__ import annotations

import copy
from dataclasses import replace
from typing import Any, Literal

from stabledge_mh.domain.models.provider_credential import ProviderCredential

# NOTE: The string members below are also exposed as named constants in
# ``app/config/constants.py`` (``ENDPOINT_CHAT_COMPLETIONS`` /
# ``ENDPOINT_RESPONSES`` / ``ENDPOINT_FILES`` /
# ``ENDPOINT_IMAGE_GENERATION`` / ``ENDPOINT_IMAGE_EDIT``). Python's
# ``Literal[...]`` syntax requires literal arguments, so the type-level
# declaration cannot reference the constants directly. Call sites must
# pass the named constants; this Literal is the *type-shape* declaration
# kept in sync by review.
#
# ``image_edit`` was added in P2 P2-2 so edits can carry their own
# ``endpoint_base_urls[image_edit]`` override. Providers that do not
# configure it inherit the credential's default ``base_url`` via the
# fallback inside :func:`resolve_base_url`, so adapter behaviour is
# unchanged when ops chooses to keep using the generation URL.
ProviderEndpoint = Literal[
    "chat_completions",
    "responses",
    "files",
    "image_generation",
    "image_edit",
]


def resolve_base_url(credential: ProviderCredential, endpoint: ProviderEndpoint) -> str:
    """
    Resolve the upstream base URL for a specific API endpoint.

    :param credential: provider key bundle from the key selector.
    :param endpoint: logical gateway endpoint family.
    :return: endpoint-specific base URL, falling back to the credential default.
    """
    endpoint_base_urls = getattr(credential, "endpoint_base_urls", None)
    if isinstance(endpoint_base_urls, dict):
        candidate = endpoint_base_urls.get(endpoint)
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()

    extra_config = getattr(credential, "extra_config", None)
    if isinstance(extra_config, dict):
        base_urls = extra_config.get("base_urls")
        if isinstance(base_urls, dict):
            candidate = base_urls.get(endpoint)
            if isinstance(candidate, str) and candidate.strip():
                return candidate.strip()

        legacy_key = f"{endpoint}_base_url"
        candidate = extra_config.get(legacy_key)
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()

    return str(credential.base_url).strip()


def credential_for_endpoint(
    credential: ProviderCredential, endpoint: ProviderEndpoint
) -> ProviderCredential:
    """
    Return a credential copy whose ``base_url`` is resolved for ``endpoint``.

    :param credential: original provider credential.
    :param endpoint: logical gateway endpoint family.
    :return: copied credential with endpoint-specific ``base_url``.
    """
    base_url = resolve_base_url(credential, endpoint)
    if isinstance(credential, ProviderCredential):
        return replace(credential, base_url=base_url)

    # Some unit tests use light-weight credential stubs. Keep the resolver tolerant
    # so endpoint routing remains an application concern, not a test fixture burden.
    clone: Any = copy.copy(credential)
    clone.base_url = base_url
    return clone
