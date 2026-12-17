from __future__ import annotations

from typing import TYPE_CHECKING, Any

from stabledge_mh.domain.enums.provider_enum import (
    CHAT_COMPLETIONS_PROVIDERS,
    FILES_PROVIDERS,
    MESSAGES_PROVIDERS,
    OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS,
    RESPONSES_PROVIDERS,
    ProviderEnum,
)
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.providers.base import (
    BaseFilesAdapter,
    BaseLlmAdapter,
    BaseMessagesAdapter,
    BaseResponsesAdapter,
    BaseTextAdapter,
)
from stabledge_mh.providers.llm.adapter_extension import AdapterExtension, load_adapter_extension
from stabledge_mh.providers.llm.anthropic.chat_completions_adapter import (
    AnthropicChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.anthropic.files_adapter import AnthropicFilesAdapter
from stabledge_mh.providers.llm.anthropic.messages_adapter import AnthropicMessagesAdapter
from stabledge_mh.providers.llm.deepseek.chat_completions_adapter import (
    DeepSeekChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.deepseek.client_factory import DeepSeekClientFactory
from stabledge_mh.providers.llm.deepseek.llm_adapter import DeepSeekLlmAdapter
from stabledge_mh.providers.llm.general_completions import GeneralCompletionsAdapter
from stabledge_mh.providers.llm.general_messages import GeneralMessagesAdapter
from stabledge_mh.providers.llm.general_responses import GeneralResponsesAdapter
from stabledge_mh.providers.llm.mimo.endpoint import MIMO_MESSAGES_ENDPOINT_PROFILE
from stabledge_mh.providers.llm.minimax.chat_completions_adapter import (
    MiniMaxChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.minimax.client_factory import MiniMaxClientFactory
from stabledge_mh.providers.llm.minimax.constants import (
    ADAPTER_KEY_MINI_MAX_CHAT_COMPLETIONS,
    ADAPTER_KEY_MINI_MAX_MESSAGES,
    ADAPTER_KEY_MINI_MAX_RESPONSES,
)
from stabledge_mh.providers.llm.minimax.messages_adapter import MiniMaxMessagesAdapter
from stabledge_mh.providers.llm.minimax.responses_adapter import MiniMaxResponsesAdapter
from stabledge_mh.providers.llm.moonshot.chat_completions_adapter import (
    MoonshotChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.moonshot.client_factory import MoonshotClientFactory
from stabledge_mh.providers.llm.moonshot.llm_adapter import MoonshotLlmAdapter
from stabledge_mh.providers.llm.openai.chat_completions_adapter import (
    OpenAIChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.openai.files_adapter import OpenAIFilesAdapter
from stabledge_mh.providers.llm.openai.responses_adapter import OpenAIResponsesAdapter
from stabledge_mh.providers.llm.provider_runtime_catalog import (
    ADAPTER_KEY_ANTHROPIC_CHAT_COMPLETIONS,
    ADAPTER_KEY_ANTHROPIC_FILES,
    ADAPTER_KEY_ANTHROPIC_MESSAGES,
    ADAPTER_KEY_DEEPSEEK_CHAT_COMPLETIONS,
    ADAPTER_KEY_DEEPSEEK_UNIFIED,
    ADAPTER_KEY_GENERAL_COMPLETIONS,
    ADAPTER_KEY_GENERAL_MESSAGES,
    ADAPTER_KEY_GENERAL_RESPONSES,
    ADAPTER_KEY_MIMO_MESSAGES,
    ADAPTER_KEY_MOONSHOT_CHAT_COMPLETIONS,
    ADAPTER_KEY_MOONSHOT_UNIFIED,
    ADAPTER_KEY_OPENAI_CHAT_COMPLETIONS,
    ADAPTER_KEY_OPENAI_FILES,
    ADAPTER_KEY_OPENAI_RESPONSES,
    ADAPTER_KEY_QWEN_CHAT_COMPLETIONS,
    ADAPTER_KEY_QWEN_UNIFIED,
    ADAPTER_KEY_ZAI_CHAT_COMPLETIONS,
    ADAPTER_KEY_ZAI_UNIFIED,
    lookup_active,
)
from stabledge_mh.providers.llm.qwen.chat_completions_adapter import (
    QwenChatCompletionsAdapter,
)
from stabledge_mh.providers.llm.qwen.client_factory import QwenClientFactory
from stabledge_mh.providers.llm.qwen.llm_adapter import QwenLlmAdapter
from stabledge_mh.providers.llm.runtime_adapter_channels import RuntimeAdapterChannel
from stabledge_mh.providers.llm.zai.chat_completions_adapter import ZAIChatCompletionsAdapter
from stabledge_mh.providers.llm.zai.client_factory import ZAIClientFactory
from stabledge_mh.providers.llm.zai.llm_adapter import ZaiLlmAdapter

if TYPE_CHECKING:
    # Extension adapters: types only. The instances come from the adapter
    # extension (``app.providers.llm.adapter_extension``), which a build may
    # leave out; nothing here imports those packages at run time.
    from stabledge_mh.providers.llm.ark.chat_completions_adapter import ArkChatCompletionsAdapter
    from stabledge_mh.providers.llm.ark.messages_adapter import ArkMessagesAdapter
    from stabledge_mh.providers.llm.ark.responses_adapter import ArkResponsesAdapter
    from stabledge_mh.providers.llm.codex_completions import CodexCompletionsAdapter
    from stabledge_mh.providers.llm.codex_responses import CodexResponsesAdapter
    from stabledge_mh.providers.llm.traffic_relay import TrafficRelayCompletionsAdapter



class ProviderAdapterRouter:
    def __init__(
        self,
        openai_adapter: OpenAIChatCompletionsAdapter,
        anthropic_adapter: AnthropicChatCompletionsAdapter,
        openai_responses_adapter: OpenAIResponsesAdapter,
        anthropic_messages_adapter: AnthropicMessagesAdapter,
        openai_files_adapter: OpenAIFilesAdapter,
        anthropic_files_adapter: AnthropicFilesAdapter,
        ark_chat_completions_adapter: ArkChatCompletionsAdapter | None = None,
        ark_messages_adapter: ArkMessagesAdapter | None = None,
        ark_responses_adapter: ArkResponsesAdapter | None = None,
        moonshot_chat_completions_adapter: MoonshotChatCompletionsAdapter | None = None,
        moonshot_llm_adapter: MoonshotLlmAdapter | None = None,
        deepseek_chat_completions_adapter: DeepSeekChatCompletionsAdapter | None = None,
        deepseek_llm_adapter: DeepSeekLlmAdapter | None = None,
        qwen_chat_completions_adapter: QwenChatCompletionsAdapter | None = None,
        qwen_llm_adapter: QwenLlmAdapter | None = None,
        zai_chat_completions_adapter: ZAIChatCompletionsAdapter | None = None,
        zai_llm_adapter: ZaiLlmAdapter | None = None,
        minimax_chat_completions_adapter: MiniMaxChatCompletionsAdapter | None = None,
        minimax_responses_adapter: MiniMaxResponsesAdapter | None = None,
        minimax_messages_adapter: MiniMaxMessagesAdapter | None = None,
        general_completions_adapter: GeneralCompletionsAdapter | None = None,
        codex_completions_adapter: CodexCompletionsAdapter | None = None,
        codex_responses_adapter: CodexResponsesAdapter | None = None,
        traffic_relay_completions_adapter: TrafficRelayCompletionsAdapter | None = None,
        general_responses_adapter: GeneralResponsesAdapter | None = None,
        general_messages_adapter: GeneralMessagesAdapter | None = None,
        mimo_messages_adapter: GeneralMessagesAdapter | None = None,
        llm_adapters: dict[ProviderEnum, BaseLlmAdapter] | None = None,
    ) -> None:
        """Initialize provider adapter routing tables.

        Dispatch tables are derived from the canonical capability
        provider sets in ``app.domain.enums.provider_enum``
        (``CHAT_COMPLETIONS_PROVIDERS`` / ``RESPONSES_PROVIDERS`` /
        ``MESSAGES_PROVIDERS`` / ``FILES_PROVIDERS``) so adding
        a new provider to a capability is a single edit in
        ``provider_enum.py`` and is then enforced by
        ``tests/unit/test_provider_capability_consistency.py``.

        :param openai_adapter: text-generation adapter implementation
            for OpenAI chat-completions style requests.
        :param anthropic_adapter: text-generation adapter implementation
            for Anthropic chat-completions style requests.
        :param openai_responses_adapter: Responses API adapter for
            OpenAI-shaped responses traffic.
        :param anthropic_messages_adapter: Anthropic Messages API
            adapter for Claude-shaped traffic.
        :param openai_files_adapter: File upload adapter for OpenAI.
        :param anthropic_files_adapter: File upload adapter for Anthropic.

        The ``ark_*``, ``codex_*``, ``traffic_relay_*`` and relay-gateway
        slots belong to the adapter extension: they are handed to it and
        ignored when the build does not ship it.
        """
        extension_overrides: dict[str, Any] = {
            "ark_chat_completions_adapter": ark_chat_completions_adapter,
            "ark_messages_adapter": ark_messages_adapter,
            "ark_responses_adapter": ark_responses_adapter,
            "codex_completions_adapter": codex_completions_adapter,
            "codex_responses_adapter": codex_responses_adapter,
            "traffic_relay_completions_adapter": traffic_relay_completions_adapter,
        }
        extension = load_adapter_extension(extension_overrides) or AdapterExtension()
        effective_moonshot_chat_adapter = (
            moonshot_chat_completions_adapter
            or MoonshotChatCompletionsAdapter(MoonshotClientFactory())
        )
        effective_zai_chat_adapter = zai_chat_completions_adapter or ZAIChatCompletionsAdapter(
            ZAIClientFactory()
        )
        effective_deepseek_chat_adapter = (
            deepseek_chat_completions_adapter
            or DeepSeekChatCompletionsAdapter(DeepSeekClientFactory())
        )
        effective_qwen_chat_adapter = qwen_chat_completions_adapter or QwenChatCompletionsAdapter(
            QwenClientFactory()
        )
        effective_minimax_chat_adapter = (
            minimax_chat_completions_adapter
            or MiniMaxChatCompletionsAdapter(MiniMaxClientFactory())
        )
        effective_minimax_responses_adapter = minimax_responses_adapter or MiniMaxResponsesAdapter(
            MiniMaxClientFactory()
        )
        effective_minimax_messages_adapter = minimax_messages_adapter or MiniMaxMessagesAdapter(
            MiniMaxClientFactory()
        )
        self._adapters: dict[ProviderEnum, BaseTextAdapter] = {
            p: (
                anthropic_adapter
                if p == ProviderEnum.ANTHROPIC
                else effective_moonshot_chat_adapter
                if p == ProviderEnum.MOONSHOT
                else effective_zai_chat_adapter
                if p == ProviderEnum.ZAI
                else effective_deepseek_chat_adapter
                if p == ProviderEnum.DEEPSEEK
                else effective_qwen_chat_adapter
                if p == ProviderEnum.QWEN
                else effective_minimax_chat_adapter
                if p == ProviderEnum.MINIMAX
                else openai_adapter
            )
            for p in CHAT_COMPLETIONS_PROVIDERS
        }
        self._adapters.update(
            {p: a for p, a in extension.chat.items() if p in CHAT_COMPLETIONS_PROVIDERS}
        )
        self._responses_adapters: dict[ProviderEnum, BaseResponsesAdapter] = {
            p: (
                effective_minimax_responses_adapter
                if p == ProviderEnum.MINIMAX
                else openai_responses_adapter
            )
            for p in RESPONSES_PROVIDERS
        }
        self._responses_adapters.update(
            {p: a for p, a in extension.responses.items() if p in RESPONSES_PROVIDERS}
        )
        self._messages_adapters: dict[ProviderEnum, BaseMessagesAdapter] = {
            p: (
                effective_minimax_messages_adapter
                if p == ProviderEnum.MINIMAX
                else anthropic_messages_adapter
            )
            for p in MESSAGES_PROVIDERS
        }
        self._messages_adapters.update(
            {p: a for p, a in extension.messages.items() if p in MESSAGES_PROVIDERS}
        )
        self._files_adapters: dict[ProviderEnum, BaseFilesAdapter] = {
            p: (anthropic_files_adapter if p == ProviderEnum.ANTHROPIC else openai_files_adapter)
            for p in FILES_PROVIDERS
        }
        effective_general_completions_adapter = (
            general_completions_adapter or GeneralCompletionsAdapter()
        )
        effective_general_responses_adapter = general_responses_adapter or GeneralResponsesAdapter()
        effective_general_messages_adapter = general_messages_adapter or GeneralMessagesAdapter()
        # MiMo ``/v1/messages`` goes to MiMo's native Anthropic Messages
        # endpoint: same general-messages stack, separate instance bound to
        # the MiMo endpoint profile (``/v1`` -> ``/anthropic`` base URL,
        # Bearer auth, type-only ``thinking``).
        effective_mimo_messages_adapter = mimo_messages_adapter or GeneralMessagesAdapter(
            endpoint_profile=MIMO_MESSAGES_ENDPOINT_PROFILE
        )
        # Default every unified-completions provider to the generic
        # ``GeneralCompletionsAdapter`` instance; provider-specific
        # adapters (e.g. ``MoonshotLlmAdapter`` for Kimi-specific fields)
        # are layered on top so they win for their own ``ProviderEnum``.
        self._llm_adapters: dict[ProviderEnum, BaseLlmAdapter] = {
            p: effective_general_completions_adapter
            for p in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS
        }
        self._llm_adapters[ProviderEnum.GENERAL_RESPONSES] = effective_general_responses_adapter
        # MiMo exposes a native Anthropic Messages endpoint; tool_use /
        # tool_result / thinking blocks pass through verbatim (no Responses
        # bridge, which rejected replayed ``function_call`` content parts).
        self._llm_adapters[ProviderEnum.MIMO] = effective_mimo_messages_adapter
        self._llm_adapters[ProviderEnum.GENERAL_MESSAGES] = effective_general_messages_adapter
        self._llm_adapters[ProviderEnum.SIMPLETEST_MESSAGES] = effective_general_messages_adapter
        self._llm_adapters[ProviderEnum.TENCENT_TOKENHUB] = effective_general_messages_adapter
        # Relays and gateways (relay Messages, Codex Responses / Completions,
        # Gemini and Traffic Relay) come from the adapter extension, in the
        # same order and under the same membership checks as before.
        self._llm_adapters.update(extension.llm)
        if moonshot_llm_adapter is not None:
            self._llm_adapters[ProviderEnum.MOONSHOT] = moonshot_llm_adapter
        elif ProviderEnum.MOONSHOT in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS:
            # Fallback for tests / minimal wiring that don't pass an
            # explicit ``MoonshotLlmAdapter``. Production callers must
            # supply one constructed with the shared
            # ``MoonshotClientFactory`` (see
            # ``app/api/dependencies.py``).
            self._llm_adapters[ProviderEnum.MOONSHOT] = MoonshotLlmAdapter(
                client_factory=MoonshotClientFactory()
            )
        if deepseek_llm_adapter is not None:
            self._llm_adapters[ProviderEnum.DEEPSEEK] = deepseek_llm_adapter
        elif ProviderEnum.DEEPSEEK in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS:
            # Same fallback policy as Moonshot above: tests / minimal
            # wiring without an explicit ``DeepSeekLlmAdapter`` still get
            # DeepSeek-shaped traffic dispatched to the dedicated adapter
            # (with KV Cache usage / reasoning_content / user_id support)
            # rather than falling back to ``GeneralCompletionsAdapter``.
            self._llm_adapters[ProviderEnum.DEEPSEEK] = DeepSeekLlmAdapter(
                client_factory=DeepSeekClientFactory()
            )
        if qwen_llm_adapter is not None:
            self._llm_adapters[ProviderEnum.QWEN] = qwen_llm_adapter
        elif ProviderEnum.QWEN in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS:
            # Same fallback policy as Moonshot / DeepSeek: tests / minimal
            # wiring without an explicit ``QwenLlmAdapter`` still get
            # Qwen-shaped traffic dispatched to the dedicated adapter
            # (with ``enable_thinking`` / ``thinking_budget`` /
            # ``reasoning_content`` / ``preserve_thinking`` / multimodal
            # ``image_url`` support) rather than falling back to
            # ``GeneralCompletionsAdapter``.
            self._llm_adapters[ProviderEnum.QWEN] = QwenLlmAdapter(
                client_factory=QwenClientFactory()
            )
        if zai_llm_adapter is not None:
            self._llm_adapters[ProviderEnum.ZAI] = zai_llm_adapter
        elif ProviderEnum.ZAI in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS:
            # Same fallback policy as Moonshot / DeepSeek / Qwen: tests /
            # minimal wiring without an explicit ``ZaiLlmAdapter`` still
            # get ZAI-shaped traffic dispatched to the dedicated adapter
            # (with ZAI ``thinking={"type":...,"clear_thinking":bool}`` /
            # ``reasoning_content`` / ``finish_reason ∈ {sensitive,
            # network_error, model_context_window_exceeded}`` /
            # business error codes 1000-1313 / multimodal-rejection
            # audits) rather than falling back to
            # ``GeneralCompletionsAdapter``.
            self._llm_adapters[ProviderEnum.ZAI] = ZaiLlmAdapter(client_factory=ZAIClientFactory())
        if llm_adapters:
            self._llm_adapters.update(llm_adapters)

        # ------------------------------------------------------------
        # Runtime-aware adapter instance registry.
        #
        # Catalog ``adapter_keys`` reference these strings; the router
        # holds the wired adapter instances so runtime dispatch reuses
        # the exact same adapter object as the legacy provider-only
        # path. We deliberately do NOT instantiate adapter classes from
        # a registry here - existing adapters depend on DI-supplied
        # ``ClientFactory`` configuration and re-instantiating them
        # would either duplicate the wiring or lose it. The trade-off
        # is that adding a new runtime requires both a catalog row and
        # a one-line entry in this dict, which is enforced at startup
        # validation (see :func:`assert_active_runtime_adapters_present`).
        # ------------------------------------------------------------

        # Resolve effective DeepSeek / Moonshot / Qwen / Zai unified
        # llm adapters once so the registry below references the same
        # instance the legacy ``_llm_adapters`` map landed on. The
        # ``self._llm_adapters.get(...)`` lookup tolerates the unlikely
        # case where ``OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS`` is
        # narrowed in the future and a provider drops out of the
        # default seed.
        unified_deepseek = self._llm_adapters.get(ProviderEnum.DEEPSEEK)
        unified_moonshot = self._llm_adapters.get(ProviderEnum.MOONSHOT)
        unified_qwen = self._llm_adapters.get(ProviderEnum.QWEN)
        unified_zai = self._llm_adapters.get(ProviderEnum.ZAI)

        registry: dict[str, Any] = {}
        registry[ADAPTER_KEY_GENERAL_COMPLETIONS] = effective_general_completions_adapter
        registry[ADAPTER_KEY_GENERAL_RESPONSES] = effective_general_responses_adapter
        registry[ADAPTER_KEY_GENERAL_MESSAGES] = effective_general_messages_adapter
        registry[ADAPTER_KEY_MIMO_MESSAGES] = effective_mimo_messages_adapter
        registry[ADAPTER_KEY_OPENAI_CHAT_COMPLETIONS] = openai_adapter
        registry[ADAPTER_KEY_OPENAI_RESPONSES] = openai_responses_adapter
        registry[ADAPTER_KEY_OPENAI_FILES] = openai_files_adapter
        registry[ADAPTER_KEY_ANTHROPIC_CHAT_COMPLETIONS] = anthropic_adapter
        registry[ADAPTER_KEY_ANTHROPIC_MESSAGES] = anthropic_messages_adapter
        registry[ADAPTER_KEY_ANTHROPIC_FILES] = anthropic_files_adapter
        registry.update(extension.by_key)
        registry[ADAPTER_KEY_DEEPSEEK_CHAT_COMPLETIONS] = effective_deepseek_chat_adapter
        if unified_deepseek is not None:
            registry[ADAPTER_KEY_DEEPSEEK_UNIFIED] = unified_deepseek
        registry[ADAPTER_KEY_MOONSHOT_CHAT_COMPLETIONS] = effective_moonshot_chat_adapter
        if unified_moonshot is not None:
            registry[ADAPTER_KEY_MOONSHOT_UNIFIED] = unified_moonshot
        registry[ADAPTER_KEY_MINI_MAX_CHAT_COMPLETIONS] = effective_minimax_chat_adapter
        registry[ADAPTER_KEY_MINI_MAX_RESPONSES] = effective_minimax_responses_adapter
        registry[ADAPTER_KEY_MINI_MAX_MESSAGES] = effective_minimax_messages_adapter
        registry[ADAPTER_KEY_QWEN_CHAT_COMPLETIONS] = effective_qwen_chat_adapter
        if unified_qwen is not None:
            registry[ADAPTER_KEY_QWEN_UNIFIED] = unified_qwen
        registry[ADAPTER_KEY_ZAI_CHAT_COMPLETIONS] = effective_zai_chat_adapter
        if unified_zai is not None:
            registry[ADAPTER_KEY_ZAI_UNIFIED] = unified_zai

        # Drop ``None`` slots so missing dependencies surface as a hard
        # ``ValidationException`` at dispatch time rather than a silent
        # null-deref. The startup validator additionally fails fast if
        # an active catalog row references an absent key here.
        self._adapter_instances_by_key: dict[str, Any] = {
            key: instance for key, instance in registry.items() if instance is not None
        }

    @property
    def adapter_instances_by_key(self) -> dict[str, Any]:
        """Public view of the runtime adapter-instance registry.

        Used by startup validation (see :mod:`app.main`) to assert
        every active catalog row's ``adapter_keys`` resolve to a
        wired adapter instance. Tests also consult this map to verify
        that runtime dispatch picks the same instance as the legacy
        provider-only path.
        """
        return dict(self._adapter_instances_by_key)

    def _resolve_runtime_adapter(
        self,
        provider: ProviderEnum,
        runtime: str,
        channel: RuntimeAdapterChannel,
    ) -> Any:
        """Look up an adapter instance via the active runtime catalogue.

        :param channel: dispatch sub-channel (see
            :class:`RuntimeAdapterChannel`). ``MESSAGES`` resolves to
            a native ``BaseMessagesAdapter``; ``MESSAGES_UNIFIED``
            resolves to a ``BaseLlmAdapter`` consumed by the
            general_completions bridge. Other channels are 1:1 with
            :class:`RouteCapabilityEnum`.
        :raises ValidationException: when no active spec exists for
            ``(provider, runtime)``, when the spec does not declare
            ``channel`` in ``adapter_keys``, or when the declared
            adapter key has no instance bound in the router. All three
            failure modes funnel through one exception type so the
            relay layer can handle them uniformly as upstream errors.
        """
        spec = lookup_active(provider, runtime)
        if spec is None:
            raise ValidationException(f"unsupported provider runtime: {provider.value}/{runtime}")
        adapter_key = spec.adapter_keys.get(channel)
        if adapter_key is None:
            raise ValidationException(
                f"runtime '{provider.value}/{runtime}' does not declare channel '{channel.value}'"
            )
        instance = self._adapter_instances_by_key.get(adapter_key)
        if instance is None:
            raise ValidationException(
                f"runtime '{provider.value}/{runtime}' channel '{channel.value}' "
                f"references unbound adapter '{adapter_key}'"
            )
        return instance

    def route(self, provider: ProviderEnum, runtime: str | None = None) -> BaseTextAdapter:
        """
        Resolve a text adapter for the target provider.

        :param provider: provider enum used to select a text adapter.
        :param runtime: optional runtime discriminator. ``None`` keeps
            the legacy provider-only dispatch (preserves zero-regression
            behaviour for existing rows). A non-empty value resolves the
            adapter via :data:`PROVIDER_RUNTIME_CATALOG`'s
            ``adapter_keys[CHAT_COMPLETIONS]`` for the active spec
            ``(provider, runtime)``.
        :return: a ``BaseTextAdapter`` implementation registered for the provider.
        :raises ValidationException: raised when the provider has no registered
            text adapter (legacy path) or the runtime/spec is unknown.
        """
        if runtime:
            return self._resolve_runtime_adapter(
                provider, runtime, RuntimeAdapterChannel.CHAT_COMPLETIONS
            )
        adapter = self._adapters.get(provider)
        if adapter is None:
            raise ValidationException(f"unsupported provider: {provider.value}")
        return adapter

    def route_responses(
        self, provider: ProviderEnum, runtime: str | None = None
    ) -> BaseResponsesAdapter:
        """
        Resolve a responses adapter for the target provider.

        :param provider: provider enum used to select a responses adapter.
        :param runtime: optional runtime discriminator (see :meth:`route`).
        :raises ValidationException: when the provider/runtime has no
            registered responses adapter.
        """
        if runtime:
            return self._resolve_runtime_adapter(provider, runtime, RuntimeAdapterChannel.RESPONSES)
        adapter = self._responses_adapters.get(provider)
        if adapter is None:
            raise ValidationException(f"unsupported responses provider: {provider.value}")
        return adapter

    def route_files(self, provider: ProviderEnum, runtime: str | None = None) -> BaseFilesAdapter:
        """
        Resolve a file upload adapter for the target provider.

        :param provider: provider used to select a files adapter.
        :param runtime: optional runtime discriminator (see :meth:`route`).
        :raises ValidationException: when the provider/runtime is not registered.
        """
        if runtime:
            return self._resolve_runtime_adapter(provider, runtime, RuntimeAdapterChannel.FILES)
        adapter = self._files_adapters.get(provider)
        if adapter is None:
            raise ValidationException(f"unsupported files provider: {provider.value}")
        return adapter

    def route_messages(
        self, provider: ProviderEnum, runtime: str | None = None
    ) -> BaseMessagesAdapter:
        """
        Resolve a Messages API adapter for the target provider.

        :param provider: provider enum used to select a messages adapter.
        :param runtime: optional runtime discriminator (see :meth:`route`).
            Resolves through ``adapter_keys[MESSAGES]`` (native Anthropic-shaped
            adapter); the alternative ``MESSAGES_UNIFIED`` channel is reached
            via :meth:`route_llm` for OpenAI-Chat-only vendors that bridge
            ``/v1/messages`` through ``general_completions``.
        :raises ValidationException: when the provider/runtime is not registered.
        """
        if runtime:
            return self._resolve_runtime_adapter(provider, runtime, RuntimeAdapterChannel.MESSAGES)
        adapter = self._messages_adapters.get(provider)
        if adapter is None:
            raise ValidationException(f"unsupported messages provider: {provider.value}")
        return adapter

    def route_llm(self, provider: ProviderEnum, runtime: str | None = None) -> BaseLlmAdapter:
        """
        Resolve a unified LLM adapter (``LlmRequest`` → ``LlmResult``) for the
        target provider. Used by ``MessagesApplicationService`` to dispatch
        chat-completions-only vendors that have been wired through the
        ``general_completions`` base provider stack.

        :param provider: provider enum used to select a unified LLM adapter.
        :param runtime: optional runtime discriminator (see :meth:`route`).
            Resolves through ``adapter_keys[MESSAGES_UNIFIED]`` for the
            active catalog spec — this is the bridge channel that lets
            DeepSeek / Moonshot / Qwen / Z.ai serve ``/v1/messages``
            via ``general_completions`` payload conversion.
        :raises ValidationException: when the provider/runtime is not registered.
        """
        if runtime:
            return self._resolve_runtime_adapter(
                provider, runtime, RuntimeAdapterChannel.MESSAGES_UNIFIED
            )
        adapter = self._llm_adapters.get(provider)
        if adapter is None:
            raise ValidationException(f"unsupported unified llm provider: {provider.value}")
        return adapter
