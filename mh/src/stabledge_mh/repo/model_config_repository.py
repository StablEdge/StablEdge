from dataclasses import dataclass, field
from decimal import Decimal
from typing import Protocol

from stabledge_mh.domain.enums.model_status_enum import ModelStatusEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.sampling_policy_enum import SamplingPolicy
from stabledge_mh.domain.enums.tool_schema_policy_enum import ToolSchemaPolicy
from stabledge_mh.domain.models.thinking_efforts import ThinkingEffortOption
from stabledge_mh.domain.models.thinking_switch import ThinkingSwitch
from stabledge_mh.domain.models.wire_rules import WireRules
from stabledge_mh.services.llm_cost_pricing import CostTokenPricing


@dataclass(slots=True)
class ModelConfigRecord:
    """
    Persistence projection of a model routing row before domain validation.

    :ivar uuid: optional UUID string for billing linkage.
    :ivar provider: backend provider enum from the ORM row.
    :ivar provider_model_name: vendor model id sent upstream.
    :ivar status: lifecycle flag (active, disabled, …).
    :ivar timeout_seconds: derived from stored millisecond timeout.
    :ivar default_temperature: dedicated ``model_config.temperature``
        column promoted from JSON ``default_params`` by migration 018.
        Always populated; never resolved from JSONB any more.
    :ivar default_max_tokens: dedicated ``model_config.max_tokens``
        column promoted from JSON ``default_params`` by migration 018.
        Always populated on the database path; Lite leaves it ``None`` when
        the model declares no output cap (P-036b).
    :ivar pricing_uuid: optional ``pricing.uuid`` for strict text billing.
    :ivar supports_temperature_override: capability flag indicating
        whether the provider model accepts a user-supplied
        ``temperature`` value. Application services enforce the flag before
        constructing provider requests, while admin/public catalog APIs
        surface it so frontends can hide the temperature input.
        for models that ignore (or reject) the parameter.
    :ivar tokens_multiplier: dedicated ``model_config.tokens_multiplier``
        column (migration 019). Carried as ``Decimal`` so the runtime
        calculator scales the billable amount without losing precision.
        Defaults to ``Decimal('1')`` (no-op).
    :ivar tokens_price_adjustment_percent: dedicated
        ``model_config.tokens_price_adjustment_percent`` column
        (migration 019). Carried as ``Decimal`` (e.g. ``Decimal('-10')``
        means 9 折). Defaults to ``Decimal('0')`` (no-op).
    :ivar cost_token_pricing: parsed ``model_config.cost_token_pricing``
        cost-side rate sheet (migration 012 + 020). ``None`` when the
        operator has not configured cost pricing or the persisted JSONB
        is unusable; the dual-ledger calculator falls back to "no
        cost-side computation" in that case.
    :ivar supports_thinking: whether the model exposes a thinking surface
        at all (``model_config.has_thinking``; canonical name in the
        provider-contract-alignment matrix). The DB column keeps its
        legacy name to avoid a wire-schema rename; the runtime always
        reads through this alias.
    :ivar supports_thinking_disabled: whether the model accepts
        ``thinking={"type":"disabled"}`` (``model_config.supports_thinking_disabled``).
        Reasoning-only models (DeepSeek thinking, Moonshot K2.6, GPT-5)
        set this to ``False`` even when ``supports_thinking=True``.
    :ivar thinking_forced: whether the model is reasoning-only and the
        application layer must reject any explicit ``disabled`` request
        (``model_config.thinking_forced``, migration 022).
    :ivar default_thinking: vendor's default behaviour when ``thinking``
        is omitted (``model_config.default_thinking``, migration 022).
        Used for documentation / audit; the gating decision does not
        consult this flag.
    :ivar thinking_efforts: parsed effort menu projected from the JSONB
        column ``model_config.thinking_efforts`` (migration 029). Empty
        list means the model exposes no configurable effort tier. One
        option may carry ``is_default`` (migration 032); the runtime
        resolves the caller's ``reasoning_effort`` id against this menu
        and falls back to the default when unset/unknown.
    :ivar runtime: optional provider runtime discriminator
        (``model_config.runtime``, migration 023). When set, the
        request pipeline restricts both adapter dispatch and key
        selection to the matching active row in
        :mod:`app.providers.llm.provider_runtime_catalog`. ``None``
        keeps the legacy provider-only routing.
    :ivar thinking_display: Anthropic ``thinking.display`` override
        (``model_config.thinking_display``, migration 035). ``None``
        lets the Anthropic-family builder default to ``summarized``.
    """

    uuid: str | None
    provider: ProviderEnum
    provider_model_name: str
    status: ModelStatusEnum
    timeout_seconds: int
    default_temperature: float
    default_max_tokens: int | None
    pricing_uuid: str | None = None
    catalog_uuid: str | None = None
    supports_temperature_override: bool = True
    tokens_multiplier: Decimal = Decimal("1")
    tokens_price_adjustment_percent: Decimal = Decimal("0")
    cost_token_pricing: CostTokenPricing | None = None
    supports_thinking: bool = False
    supports_thinking_disabled: bool = False
    thinking_forced: bool = False
    default_thinking: bool = False
    thinking_efforts: list[ThinkingEffortOption] = field(default_factory=list)
    thinking_display: str | None = None
    runtime: str | None = None
    # Sampling-parameter policy (migration 031). Drives whether the
    # provider runtime forwards / strips ``temperature`` / ``top_p`` /
    # ``top_k`` based on the resolved thinking state.
    sampling_policy: SamplingPolicy = SamplingPolicy.UNRESTRICTED
    # Tool-schema policy (migration 121). Drives whether the Chat
    # Completions converters rewrite tool ``parameters`` so that no
    # constrained node lacks an explicit ``type``. Unknown stored values
    # are read as ``passthrough``.
    tool_schema_policy: ToolSchemaPolicy = ToolSchemaPolicy.PASSTHROUGH
    # Dedicated API pool binding (migration 038). ``None`` keeps the
    # legacy ``provider_api_key.runtime`` credential path and a public
    # model. A non-null value makes the model dedicated: ``/v1/messages``
    # re-checks the caller's company assignment before selecting a key
    # from the pool.
    api_pool_uuid: str | None = None
    context_window_tokens: int | None = None
    # Thinking on / off switch of a generic type (P-005). Set only by Lite
    # (provider entry or preset connection); the database path leaves it None.
    thinking_switch: ThinkingSwitch | None = None
    # Declared upstream output cap (P-036b). Set only by Lite; the database
    # path leaves it None (its ``max_tokens`` is a default, not a cap).
    max_output_tokens: int | None = None
    # Wire rules of a generic type (T5). Set only by Lite (preset connection,
    # provider or model entry); the database path leaves it None.
    wire_rules: WireRules | None = None


class ModelConfigRepository(Protocol):
    async def get_by_model_id(self, model_id: str) -> ModelConfigRecord | None:
        """
        Look up persisted routing and defaults for a gateway ``model_id``.

        :param model_id: client-facing model identifier.
        :return: ORM-mapped record or ``None`` if unknown.
        """
        ...
