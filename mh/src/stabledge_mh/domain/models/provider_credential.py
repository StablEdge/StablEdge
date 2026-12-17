# Define Provider credential domain model
from dataclasses import dataclass, field
from typing import Any, Literal

from stabledge_mh.domain.enums.provider_enum import ProviderEnum

AnthropicApiAuth = Literal["x_api_key", "bearer"]


@dataclass(slots=True)
class ProviderCredential:
    """
    One decryptable provider API key row plus routing metadata.

    :ivar provider: logical provider this credential belongs to.
    :ivar api_key: secret token (plaintext after repository load).
    :ivar priority: numeric priority for failover ordering (lower = preferred).
    :ivar key_id: stable identifier for logs and error messages.
    :ivar base_url: upstream HTTP origin for this credential.
    :ivar extra_config: optional JSON bag from persistence (auth hints, etc.).
    :ivar endpoint_base_urls: optional endpoint-specific upstream base URLs.
    :ivar anthropic_api_auth: header style for Anthropic-compatible vendors.
    """

    provider: ProviderEnum
    api_key: str
    priority: int
    key_id: str
    base_url: str
    extra_config: dict[str, Any] | None = None
    endpoint_base_urls: dict[str, str] = field(default_factory=dict)
    anthropic_api_auth: AnthropicApiAuth = "x_api_key"
    # Provider runtime discriminator (migration 023). ``None`` keeps
    # this credential in the legacy pool that only serves
    # ``model_config.runtime IS NULL`` traffic. When set the value
    # MUST match an active spec in ``provider_runtime_catalog`` and
    # the credential is only selected for traffic whose model points
    # at the same runtime.
    runtime: str | None = None
