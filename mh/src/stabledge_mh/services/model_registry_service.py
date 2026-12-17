from dataclasses import dataclass, field
from decimal import Decimal
from typing import Protocol

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.model_status_enum import ModelStatusEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.sampling_policy_enum import SamplingPolicy
from stabledge_mh.domain.enums.tool_schema_policy_enum import ToolSchemaPolicy
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.thinking_efforts import ThinkingEffortOption
from stabledge_mh.domain.models.thinking_switch import ThinkingSwitch
from stabledge_mh.domain.models.wire_rules import WireRules
from stabledge_mh.repo.model_config_repository import ModelConfigRepository
from stabledge_mh.services.llm_cost_pricing import CostTokenPricing


@dataclass(slots=True)
class RegisteredModel:
    """
    Resolved model metadata used by application services for routing and defaults.

    :ivar uuid: optional persistence UUID for billing rows.
    :ivar model_id: client-facing model identifier from the API.
    :ivar provider: backend provider enum (OpenAI, Anthropic, …).
    :ivar provider_model_name: upstream model name sent to the vendor API.
    :ivar timeout_seconds: HTTP timeout budget for provider calls.
    :ivar default_temperature: registry default when the request omits temperature.
    :ivar default_max_tokens: registry default when the request omits max tokens;
        ``None`` (Lite only, no declared output cap) leaves it to the request
        builder's protocol rule (P-036b).
    :ivar pricing_uuid: optional ``pricing.uuid`` required by strict text billing.
    :ivar tokens_multiplier: per-model billing tokens multiplier persisted
        on ``model_config.tokens_multiplier`` (migration 019). Carried as
        ``Decimal`` so the calculator scales without losing precision.
        Defaults to ``Decimal('1')`` so the strategy is a no-op when the
        operator never edited the row.
    :ivar tokens_price_adjustment_percent: per-model billing percentage
        discount / markup persisted on
        ``model_config.tokens_price_adjustment_percent`` (migration 019).
        Default ``Decimal('0')`` = no-op.
    :ivar cost_token_pricing: cost-side per-million-token rate sheet
        parsed from ``model_config.cost_token_pricing`` (migration 012
        + 020). Consumed by the dual-ledger calculator to record
        ``llm_text_usage.amount`` / ``currency`` (cost side); ``None``
        when the operator has not configured cost pricing for the model.
    :ivar supports_thinking: model-level capability flag projected from
        ``model_config.has_thinking``. Phase 3 of provider-contract-alignment
        gates ``thinking={"type":"enabled"}`` requests on this flag.
    :ivar supports_thinking_disabled: whether the model accepts an
        explicit ``thinking={"type":"disabled"}`` (projected from
        ``model_config.supports_thinking_disabled``). When ``False``,
        provider runtime must reject the request with
        ``NonRetryableProviderException(VALIDATION_ERROR)``.
    :ivar thinking_forced: reasoning-only flag (projected from
        ``model_config.thinking_forced``). When ``True``, provider runtime
        must reject ``thinking={"type":"disabled"}`` regardless of
        ``supports_thinking_disabled``.
    :ivar default_thinking: vendor's default thinking behaviour when
        ``thinking`` is omitted (projected from
        ``model_config.default_thinking``). Documentation only.
    :ivar thinking_efforts: operator-curated effort menu projected from
        ``model_config.thinking_efforts`` (migration 029). Surfaced via
        the public + admin APIs so callers know the full effort menu;
        the runtime resolves the caller's ``reasoning_effort`` id
        against this menu, falling back to the ``is_default`` option
        (migration 032). One option may carry ``is_default``.
    :ivar runtime: optional provider runtime discriminator
        (projected from ``model_config.runtime``, migration 023).
        ``None`` selects the legacy provider-only dispatch and the
        OpenAI-compatible shared key pool fallback. When set the
        request pipeline (``ApiKeySelector`` and
        ``ProviderAdapterRouter``) restricts both the credential pool
        and the adapter instance to the matching active row in
        :mod:`app.providers.llm.provider_runtime_catalog`.
    """

    uuid: str | None
    model_id: str
    provider: ProviderEnum
    provider_model_name: str
    timeout_seconds: int
    default_temperature: float
    default_max_tokens: int | None
    pricing_uuid: str | None = None
    catalog_uuid: str | None = None
    tokens_multiplier: Decimal = Decimal("1")
    tokens_price_adjustment_percent: Decimal = Decimal("0")
    cost_token_pricing: CostTokenPricing | None = None
    supports_thinking: bool = False
    supports_thinking_disabled: bool = False
    thinking_forced: bool = False
    default_thinking: bool = False
    thinking_efforts: list[ThinkingEffortOption] = field(default_factory=list)
    thinking_display: str | None = None
    supports_temperature_override: bool = True
    runtime: str | None = None
    # Sampling-parameter policy projected from
    # ``model_config.sampling_policy`` (migration 031). Consumed by the
    # Anthropic-family builders to gate ``temperature`` / ``top_p`` /
    # ``top_k`` against the resolved thinking state.
    sampling_policy: SamplingPolicy = SamplingPolicy.UNRESTRICTED
    # Tool-schema policy projected from ``model_config.tool_schema_policy``
    # (migration 121). Consumed by the Chat Completions converters to decide
    # whether tool ``parameters`` get explicit property types.
    tool_schema_policy: ToolSchemaPolicy = ToolSchemaPolicy.PASSTHROUGH
    # Dedicated API pool binding (migration 038). ``None`` keeps the
    # legacy ``provider_api_key.runtime`` credential path (public model).
    # When set, the messages access guard requires the caller's company
    # to hold an active assignment to this pool, and the key selector
    # draws credentials from the pool instead of ``provider_api_key``.
    api_pool_uuid: str | None = None
    context_window_tokens: int | None = None
    # Thinking on / off switch of a generic type (P-005); None = not declared.
    thinking_switch: ThinkingSwitch | None = None
    # Declared upstream output cap (P-036b). Set only by Lite; a caller's larger
    # max tokens is lowered to it. None = unknown, nothing is lowered.
    max_output_tokens: int | None = None
    # Wire rules of a generic type (T5); None = protocol baseline.
    wire_rules: WireRules | None = None

    def effective_max_tokens(self, requested: int | None) -> int | None:
        """The caller's value, else the registry default, never above the declared cap."""
        value = requested if requested is not None else self.default_max_tokens
        cap = self.max_output_tokens
        if value is not None and cap is not None and value > cap:
            return cap
        return value


class ModelRegistryPort(Protocol):
    """Structural type for anything that resolves gateway model routing."""

    async def get_model_config(self, model_id: str) -> RegisteredModel: ...


class ModelRegistryService:
    def __init__(self, model_config_repository: ModelConfigRepository) -> None:
        """
        :param model_config_repository: persistence port for model routing rows.
        """
        self._model_config_repository = model_config_repository

    async def get_model_config(self, model_id: str) -> RegisteredModel:
        """
        Resolve and validate a model configuration for gateway traffic.

        :param model_id: client-supplied model identifier.
        :return: ``RegisteredModel`` with provider mapping and defaults.
        :raises ValidationException: when unknown or inactive.
        """
        config = await self._model_config_repository.get_by_model_id(model_id)
        if config is None:
            raise ValidationException(
                f"model_id not found: {model_id}",
                code=ErrorCodeEnum.MODEL_NOT_FOUND,
            )
        if config.status != ModelStatusEnum.ACTIVE:
            raise ValidationException(f"model_id is not active: {model_id}")

        return RegisteredModel(
            uuid=config.uuid,
            model_id=model_id,
            provider=config.provider,
            provider_model_name=config.provider_model_name,
            timeout_seconds=config.timeout_seconds,
            default_temperature=config.default_temperature,
            default_max_tokens=config.default_max_tokens,
            pricing_uuid=config.pricing_uuid,
            catalog_uuid=config.catalog_uuid,
            tokens_multiplier=config.tokens_multiplier,
            tokens_price_adjustment_percent=config.tokens_price_adjustment_percent,
            cost_token_pricing=config.cost_token_pricing,
            supports_thinking=config.supports_thinking,
            supports_thinking_disabled=config.supports_thinking_disabled,
            thinking_forced=config.thinking_forced,
            default_thinking=config.default_thinking,
            thinking_efforts=list(config.thinking_efforts),
            thinking_display=config.thinking_display,
            supports_temperature_override=config.supports_temperature_override,
            runtime=config.runtime,
            sampling_policy=config.sampling_policy,
            tool_schema_policy=config.tool_schema_policy,
            api_pool_uuid=config.api_pool_uuid,
            context_window_tokens=config.context_window_tokens,
            thinking_switch=config.thinking_switch,
            max_output_tokens=config.max_output_tokens,
            wire_rules=config.wire_rules,
        )
