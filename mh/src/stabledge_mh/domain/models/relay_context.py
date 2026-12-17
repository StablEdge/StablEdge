from dataclasses import dataclass, field

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.enums.sampling_policy_enum import SamplingPolicy
from stabledge_mh.domain.enums.tool_schema_policy_enum import ToolSchemaPolicy
from stabledge_mh.domain.models.thinking_efforts import ThinkingEffortOption
from stabledge_mh.domain.models.thinking_switch import ThinkingSwitch
from stabledge_mh.domain.models.wire_rules import WireRules


@dataclass(slots=True)
class RelayContext:
    """Per-call routing/tracing context handed to provider adapters.

    :ivar trace_id: distributed trace identifier.
    :ivar request_id: per-request identifier.
    :ivar model_id: client-supplied model slug.
    :ivar provider: resolved provider for this call.
    :ivar provider_model: vendor-side model identifier.
    :ivar timeout_seconds: per-call timeout for provider HTTP requests.
    :ivar is_stream: whether the call is a streaming request (LLM only).
    :ivar capability: route capability the adapter must serve. Image
        adapters use this to dispatch between
        ``/v1/image/generations`` and ``/v1/image/edits`` semantics
        without introducing a boolean ``is_edit`` field. Default is
        ``IMAGE_GENERATION`` to keep LLM call sites compatible (text
        adapters ignore this field today).
    :ivar supports_thinking: model-level capability flag (mirrors
        ``RegisteredModel.supports_thinking``). Provider runtime gating
        consults this in :func:`app.providers.llm.thinking_gating.gate_thinking`
        when ``request.thinking == {"type":"enabled"}``.
    :ivar supports_thinking_disabled: model-level capability flag
        (mirrors ``RegisteredModel.supports_thinking_disabled``). When
        ``False``, ``request.thinking == {"type":"disabled"}`` must be
        rejected.
    :ivar thinking_forced: reasoning-only flag (mirrors
        ``RegisteredModel.thinking_forced``). When ``True``,
        ``request.thinking == {"type":"disabled"}`` must be rejected
        regardless of ``supports_thinking_disabled``.
    :ivar default_thinking: documents the vendor's behaviour when
        ``thinking`` is omitted (``thinking=None``); not consulted by
        gating, used only for audit / observability.
    :ivar thinking_efforts: operator-defined effort menu projected from
        ``model_config.thinking_efforts`` (migration 029). Empty list
        means the model exposes no configurable effort tier. Provider
        builders pass this menu to
        :func:`app.providers.llm.thinking_gating.apply_thinking_effort`,
        which resolves the caller's ``request.reasoning_effort`` id
        against it (falling back to the option flagged ``is_default``).
        Migration 032 retired the per-row ``thinking_effort`` pin in
        favour of this request-time resolution.
    :ivar supports_temperature: whether the model accepts ``temperature``
        and ``top_p`` sampling parameters. Reasoning-only models (o-series)
        typically do not; the adapter must suppress these fields when False.
    :ivar sampling_policy: declarative sampling-parameter policy projected
        from ``model_config.sampling_policy`` (migration 031). The
        Anthropic-family builders pass this to
        :func:`app.providers.llm.sampling_policy.resolve_sampling` (kept
        in the provider layer to honour the domain→provider dependency
        direction) to decide whether ``temperature`` / ``top_p`` /
        ``top_k`` survive based on the resolved thinking state.
    :ivar tool_schema_policy: declarative tool ``parameters`` shaping policy
        projected from ``model_config.tool_schema_policy`` (migration 121).
        The Chat Completions request builders / adapters pass it to
        :func:`app.providers.llm.tool_schema_explicit_type.apply_tool_schema_policy`;
        ``passthrough`` (default) keeps today's payload byte-for-byte.
    :ivar thinking_display: Anthropic ``thinking.display`` override
        projected from ``model_config.thinking_display`` (migration 035).
        ``None`` means the Anthropic-family builder applies the family
        default (``summarized``). Explicit ``omitted`` suppresses
        thinking content blocks for latency-sensitive traffic.
    :ivar thinking_switch: declared on / off switch of a generic type
        (P-005, mirrors ``RegisteredModel.thinking_switch``). Read only by
        the generic Chat Completions builder; ``None`` keeps today's payload.
    :ivar context_window_tokens: the model's context window
        (``RegisteredModel.context_window_tokens``). Messages-protocol
        builders derive the fallback ``max_tokens`` from it (P-040);
        ``None`` means unknown.
    :ivar input_tokens_estimate: estimated input tokens of the request (text
        only, never above the real count by design); builders keep
        ``max_tokens`` within ``window - input`` (P-040). ``None``: no clip.
    :ivar wire_rules: declared wire rules of a generic type (T5, mirrors
        ``RegisteredModel.wire_rules``). Read by the generic builders and,
        for ``auto_cache_breakpoints``, by the Messages adapter; ``None``
        keeps today's payload.
    :ivar auto_cache_ttl: ``cache_control.ttl`` of automatic cache
        breakpoints: the model scope's declared default duration
        when it is not the protocol default; ``None`` sends no ``ttl``.
    """

    trace_id: str
    request_id: str
    model_id: str
    provider: ProviderEnum
    provider_model: str
    timeout_seconds: int
    is_stream: bool = False
    capability: RouteCapabilityEnum = RouteCapabilityEnum.IMAGE_GENERATION
    supports_thinking: bool = False
    supports_thinking_disabled: bool = False
    thinking_forced: bool = False
    default_thinking: bool = False
    thinking_efforts: list[ThinkingEffortOption] = field(default_factory=list)
    supports_temperature: bool = True
    sampling_policy: SamplingPolicy = SamplingPolicy.UNRESTRICTED
    tool_schema_policy: ToolSchemaPolicy = ToolSchemaPolicy.PASSTHROUGH
    thinking_display: str | None = None
    thinking_switch: ThinkingSwitch | None = None
    context_window_tokens: int | None = None
    input_tokens_estimate: int | None = None
    wire_rules: WireRules | None = None
    auto_cache_ttl: str | None = None
