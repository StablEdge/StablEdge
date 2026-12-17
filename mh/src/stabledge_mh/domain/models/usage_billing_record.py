from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any


@dataclass(slots=True)
class UsageBillingRecord:
    """Normalized usage/billing snapshot for LLM-domain provider calls.

    Image-domain calls use ``multimedia_usage``; this shape mirrors the
    ``llm_text_usage`` denormalized token columns plus raw usage.
    """

    uuid: str
    request_id: str | None
    model_uuid: str | None
    provider: str
    model_id: str
    input_tokens: int = 0
    output_tokens: int = 0
    cache_creation_input_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_creation_1h_input_tokens: int = 0
    reasoning_tokens: int = 0
    amount: Decimal | None = None
    currency: str | None = None
    raw_usage: dict[str, Any] = field(default_factory=dict)
    extra_config: dict[str, Any] = field(default_factory=dict)
