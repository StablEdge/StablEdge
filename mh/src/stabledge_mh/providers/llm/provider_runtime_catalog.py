"""LLM provider-runtime catalogue — code-side single source of truth.

This module owns the row tuple :data:`PROVIDER_RUNTIME_CATALOG` and
the :class:`ProviderRuntimeSpec` dataclass. Every supporting concept
lives in a dedicated file so each piece keeps a single responsibility:

* ``ProviderRuntimeSpec.endpoints`` — public-route vocabulary in
  :class:`app.domain.enums.route_capability_enum.RouteCapabilityEnum`.
* ``ProviderRuntimeSpec.adapter_keys`` keys — internal dispatch
  vocabulary in
  :class:`app.providers.llm.runtime_adapter_channels.RuntimeAdapterChannel`
  (``MESSAGES_UNIFIED`` is the only sub-channel without a public-route
  counterpart; see that module for the rationale).
* :data:`RUNTIME_STATUSES` / :data:`RUNTIME_AUTH_STYLES` — closed
  string sets in :mod:`app.config.llm_constants`.
* ``ADAPTER_KEY_<PROVIDER>_*`` — adapter-instance handles in each
  provider's ``constants.py``; keys of the optional adapter extension
  come from :mod:`app.providers.llm.extension_adapter_keys` so naming
  them does not import those provider packages. The router wires the same constants
  into ``_adapter_instances_by_key`` so a typo here fails startup
  validation, not the first request.
* Lookup helpers / catalog self-validator — sibling modules
  ``provider_runtime_catalog_lookup`` and
  ``provider_runtime_catalog_validation``; re-exported below for a
  stable import path.

Why a catalogue at all?
-----------------------

Routing by ``ProviderEnum`` alone breaks once the same protocol family
ships through several runtime variants (``api.openai.com`` vs a
reverse proxy vs Azure OpenAI). The catalogue makes the variant a
first-class string in ``model_config.runtime`` and
``provider_api_key.runtime``, with ``status='inactive'`` rows acting as
"planned but not implemented" placeholders. Adding a runtime always
means: implement the adapter → wire it into
:class:`ProviderAdapterRouter` → flip the catalog row to ``active``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Mapping

from stabledge_mh.config.distribution import (
    DISTRIBUTIONS_ALL,
    DISTRIBUTIONS_OFFICIAL_ONLY,
    DISTRIBUTIONS_SERVER,
)
from stabledge_mh.config.llm_constants import (
    AUTH_STYLE_AZURE_API_KEY,
    AUTH_STYLE_BEARER,
    AUTH_STYLE_X_API_KEY,
    RUNTIME_AUTH_STYLES,
    RUNTIME_STATUS_ACTIVE,
    RUNTIME_STATUS_INACTIVE,
    RUNTIME_STATUSES,
)
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.providers.llm.anthropic.constants import (
    ADAPTER_KEY_ANTHROPIC_CHAT_COMPLETIONS,
    ADAPTER_KEY_ANTHROPIC_FILES,
    ADAPTER_KEY_ANTHROPIC_MESSAGES,
)
from stabledge_mh.providers.llm.deepseek.constants import (
    ADAPTER_KEY_DEEPSEEK_CHAT_COMPLETIONS,
    ADAPTER_KEY_DEEPSEEK_UNIFIED,
)
from stabledge_mh.providers.llm.extension_adapter_keys import (
    ADAPTER_KEY_ARK_CHAT_COMPLETIONS,
    ADAPTER_KEY_ARK_MESSAGES,
    ADAPTER_KEY_ARK_RESPONSES,
    ADAPTER_KEY_CODEX_COMPLETIONS,
    ADAPTER_KEY_CODEX_RESPONSES,
    ADAPTER_KEY_GEMINI_COMPLETIONS,
    ADAPTER_KEY_TRAFFIC_RELAY_COMPLETIONS,
)
from stabledge_mh.providers.llm.general_completions.constants import ADAPTER_KEY_GENERAL_COMPLETIONS
from stabledge_mh.providers.llm.general_messages.constants import ADAPTER_KEY_GENERAL_MESSAGES
from stabledge_mh.providers.llm.general_responses.constants import ADAPTER_KEY_GENERAL_RESPONSES
from stabledge_mh.providers.llm.mimo.constants import ADAPTER_KEY_MIMO_MESSAGES
from stabledge_mh.providers.llm.minimax.constants import (
    ADAPTER_KEY_MINI_MAX_CHAT_COMPLETIONS,
    ADAPTER_KEY_MINI_MAX_MESSAGES,
    ADAPTER_KEY_MINI_MAX_RESPONSES,
)
from stabledge_mh.providers.llm.moonshot.constants import (
    ADAPTER_KEY_MOONSHOT_CHAT_COMPLETIONS,
    ADAPTER_KEY_MOONSHOT_UNIFIED,
)
from stabledge_mh.providers.llm.openai.constants import (
    ADAPTER_KEY_OPENAI_CHAT_COMPLETIONS,
    ADAPTER_KEY_OPENAI_FILES,
    ADAPTER_KEY_OPENAI_RESPONSES,
)
from stabledge_mh.providers.llm.qwen.constants import (
    ADAPTER_KEY_QWEN_CHAT_COMPLETIONS,
    ADAPTER_KEY_QWEN_UNIFIED,
)
from stabledge_mh.providers.llm.runtime_adapter_channels import (
    RuntimeAdapterChannel,
)
from stabledge_mh.providers.llm.zai.constants import (
    ADAPTER_KEY_ZAI_CHAT_COMPLETIONS,
    ADAPTER_KEY_ZAI_UNIFIED,
)

# Subset of :class:`RouteCapabilityEnum` valid for an LLM runtime spec.
# Image-only capabilities (``IMAGE_GENERATION`` / ``IMAGE_EDIT`` /
# ``IMAGE_VISION``) deliberately stay out — the LLM runtime catalogue
# does not own image dispatch.
RUNTIME_LLM_ROUTE_CAPABILITIES: frozenset[RouteCapabilityEnum] = frozenset(
    {
        RouteCapabilityEnum.CHAT_COMPLETIONS,
        RouteCapabilityEnum.RESPONSES,
        RouteCapabilityEnum.MESSAGES,
        RouteCapabilityEnum.FILES,
    }
)


@dataclass(frozen=True, slots=True)
class ProviderRuntimeSpec:
    """One runtime declaration.

    :ivar provider: protocol family / brand the runtime belongs to;
        always a member of :class:`ProviderEnum`.
    :ivar runtime: stable identifier referenced by
        ``model_config.runtime`` and ``provider_api_key.runtime``.
        Convention: ``<provider>_<variant>``.
    :ivar status: member of :data:`RUNTIME_STATUSES`.
    :ivar label: human-readable name for admin UIs.
    :ivar auth_style: header convention upstream expects; member of
        :data:`RUNTIME_AUTH_STYLES`.
    :ivar endpoints: tuple of public route capabilities this runtime
        serves. Members must come from
        :data:`RUNTIME_LLM_ROUTE_CAPABILITIES`.
    :ivar adapter_keys: mapping ``RuntimeAdapterChannel -> adapter-instance key``.
        ``MESSAGES_UNIFIED`` covers the public ``MESSAGES`` capability
        for OpenAI-Chat-only vendors that bridge ``/v1/messages``
        through ``general_completions``. The instance keys must be
        registered with :class:`ProviderAdapterRouter` for active
        runtimes; inactive rows may leave the dict empty.
    :ivar default_host_patterns: hosts the gateway expects this
        runtime's ``provider_api_key.base_url`` to live on. Mismatches
        emit a soft warning only.
    :ivar credential_provider: optional opt-in to share another
        provider's key pool. Reserved for future runtimes that wish
        to declare credential reuse explicitly instead of relying on
        the legacy ``OPENAI_COMPATIBLE_KEY_POOL_PROVIDERS`` heuristic.
    :ivar distributions: distributions (``MH_DISTRIBUTION``) this row
        ships in. Rows outside the running distribution behave as if
        absent: not listed, not resolvable, not routable. Internal
        relays / gateways are declared official-only here as data, so
        no business code branches on a provider name.
    :ivar default_base_url: documented first-party endpoint root, used when a
        stand-alone deployment (the Me core) leaves ``base_url`` empty. Only
        official rows carry one; protocol rows (``general_*``) and relays
        stay ``None`` so their ``base_url`` remains mandatory. The server
        gateway never reads it (keys there always carry a ``base_url``).
    :ivar label_zh: Simplified Chinese ``label`` for configuration UIs that
        localise ``provider-types`` (zh-CN); ``None`` falls back to ``label``.
    """

    provider: ProviderEnum
    runtime: str
    status: str
    label: str
    auth_style: str
    endpoints: tuple[RouteCapabilityEnum, ...]
    adapter_keys: Mapping[RuntimeAdapterChannel, str] = field(default_factory=dict)
    default_host_patterns: tuple[str, ...] = field(default_factory=tuple)
    credential_provider: ProviderEnum | None = None
    distributions: frozenset[str] = DISTRIBUTIONS_ALL
    default_base_url: str | None = None
    label_zh: str | None = None


# ---------------------------------------------------------------------------
# The catalogue
# ---------------------------------------------------------------------------
#
# Convention: list one ``<provider>_official`` row per provider with a
# native first-party adapter, then any reverse-proxy / cloud-vendor
# variants as ``inactive`` placeholders. Reorder freely; lookups go
# through the helpers below.

PROVIDER_RUNTIME_CATALOG: tuple[ProviderRuntimeSpec, ...] = (
    # ----- OpenAI -----
    ProviderRuntimeSpec(
        provider=ProviderEnum.OPENAI,
        runtime="openai_official",
        distributions=DISTRIBUTIONS_SERVER,
        status=RUNTIME_STATUS_ACTIVE,
        label="OpenAI Official",
        label_zh="OpenAI 官方",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(
            RouteCapabilityEnum.CHAT_COMPLETIONS,
            RouteCapabilityEnum.RESPONSES,
            RouteCapabilityEnum.FILES,
        ),
        adapter_keys=MappingProxyType(
            {
                RuntimeAdapterChannel.CHAT_COMPLETIONS: ADAPTER_KEY_OPENAI_CHAT_COMPLETIONS,
                RuntimeAdapterChannel.RESPONSES: ADAPTER_KEY_OPENAI_RESPONSES,
                RuntimeAdapterChannel.FILES: ADAPTER_KEY_OPENAI_FILES,
            }
        ),
        default_host_patterns=("api.openai.com",),
        default_base_url="https://api.openai.com/v1",
    ),
    ProviderRuntimeSpec(
        provider=ProviderEnum.OPENAI,
        runtime="openai_azure",
        status=RUNTIME_STATUS_INACTIVE,
        label="Azure OpenAI (placeholder)",
        auth_style=AUTH_STYLE_AZURE_API_KEY,
        endpoints=(RouteCapabilityEnum.CHAT_COMPLETIONS, RouteCapabilityEnum.RESPONSES),
        default_host_patterns=(".cognitiveservices.azure.com",),
    ),
    # ----- Native protocol baselines -----
    ProviderRuntimeSpec(
        provider=ProviderEnum.GENERAL_COMPLETIONS,
        runtime="general_completions",
        status=RUNTIME_STATUS_ACTIVE,
        label="General Chat Completions Baseline",
        label_zh="任意 OpenAI 兼容服务（Chat Completions）",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(RouteCapabilityEnum.MESSAGES,),
        adapter_keys=MappingProxyType(
            {RuntimeAdapterChannel.MESSAGES_UNIFIED: ADAPTER_KEY_GENERAL_COMPLETIONS}
        ),
    ),
    ProviderRuntimeSpec(
        provider=ProviderEnum.GENERAL_RESPONSES,
        runtime="general_responses",
        status=RUNTIME_STATUS_ACTIVE,
        label="General Responses Baseline",
        label_zh="任意 OpenAI 兼容服务（Responses）",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(RouteCapabilityEnum.MESSAGES,),
        adapter_keys=MappingProxyType(
            {RuntimeAdapterChannel.MESSAGES_UNIFIED: ADAPTER_KEY_GENERAL_RESPONSES}
        ),
    ),
    ProviderRuntimeSpec(
        provider=ProviderEnum.GENERAL_MESSAGES,
        runtime="general_messages",
        status=RUNTIME_STATUS_ACTIVE,
        label="General Messages Baseline",
        label_zh="任意 Anthropic 兼容服务（Messages）",
        auth_style=AUTH_STYLE_X_API_KEY,
        endpoints=(RouteCapabilityEnum.MESSAGES,),
        adapter_keys=MappingProxyType(
            {RuntimeAdapterChannel.MESSAGES_UNIFIED: ADAPTER_KEY_GENERAL_MESSAGES}
        ),
    ),
    ProviderRuntimeSpec(
        provider=ProviderEnum.TENCENT_TOKENHUB,
        runtime="tencent_tokenhub_messages",
        status=RUNTIME_STATUS_ACTIVE,
        label="Tencent TokenHub Hunyuan (Anthropic Messages)",
        label_zh="腾讯云 TokenHub 混元（Anthropic Messages）",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(RouteCapabilityEnum.MESSAGES,),
        adapter_keys=MappingProxyType(
            {RuntimeAdapterChannel.MESSAGES_UNIFIED: ADAPTER_KEY_GENERAL_MESSAGES}
        ),
        default_host_patterns=("tokenhub.tencentmaas.com",),
    ),
    # ----- Codex (OpenAI Responses reverse gateway; /v1/messages bridged) -----
    # ----- Anthropic -----
    ProviderRuntimeSpec(
        provider=ProviderEnum.ANTHROPIC,
        runtime="anthropic_official",
        distributions=DISTRIBUTIONS_SERVER,
        status=RUNTIME_STATUS_ACTIVE,
        label="Anthropic Official",
        label_zh="Anthropic 官方",
        auth_style=AUTH_STYLE_X_API_KEY,
        endpoints=(
            RouteCapabilityEnum.CHAT_COMPLETIONS,
            RouteCapabilityEnum.MESSAGES,
            RouteCapabilityEnum.FILES,
        ),
        adapter_keys=MappingProxyType(
            {
                RuntimeAdapterChannel.CHAT_COMPLETIONS: ADAPTER_KEY_ANTHROPIC_CHAT_COMPLETIONS,
                RuntimeAdapterChannel.MESSAGES: ADAPTER_KEY_ANTHROPIC_MESSAGES,
                RuntimeAdapterChannel.FILES: ADAPTER_KEY_ANTHROPIC_FILES,
            }
        ),
        default_host_patterns=("api.anthropic.com",),
        default_base_url="https://api.anthropic.com",
    ),
    # ----- ARK / Doubao -----
    ProviderRuntimeSpec(
        provider=ProviderEnum.ARK,
        runtime="ark_official",
        status=RUNTIME_STATUS_INACTIVE,
        label="ARK / Doubao Official (placeholder)",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(
            RouteCapabilityEnum.CHAT_COMPLETIONS,
            RouteCapabilityEnum.RESPONSES,
            RouteCapabilityEnum.MESSAGES,
        ),
        default_host_patterns=("ark.cn-beijing.volces.com",),
    ),
    # ----- DeepSeek (chat-completions native; /v1/messages bridged via general_completions) -----
    ProviderRuntimeSpec(
        provider=ProviderEnum.DEEPSEEK,
        runtime="deepseek_official",
        distributions=DISTRIBUTIONS_SERVER,
        status=RUNTIME_STATUS_ACTIVE,
        label="DeepSeek Official",
        label_zh="DeepSeek 官方",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(RouteCapabilityEnum.CHAT_COMPLETIONS, RouteCapabilityEnum.MESSAGES),
        adapter_keys=MappingProxyType(
            {
                RuntimeAdapterChannel.CHAT_COMPLETIONS: ADAPTER_KEY_DEEPSEEK_CHAT_COMPLETIONS,
                RuntimeAdapterChannel.MESSAGES_UNIFIED: ADAPTER_KEY_DEEPSEEK_UNIFIED,
            }
        ),
        default_host_patterns=("api.deepseek.com",),
        default_base_url="https://api.deepseek.com",
    ),
    # ----- Moonshot / Kimi (same bridge model as DeepSeek) -----
    ProviderRuntimeSpec(
        provider=ProviderEnum.MOONSHOT,
        runtime="moonshot_official",
        distributions=DISTRIBUTIONS_SERVER,
        status=RUNTIME_STATUS_ACTIVE,
        label="Moonshot / Kimi Official",
        label_zh="月之暗面 Kimi 官方",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(RouteCapabilityEnum.CHAT_COMPLETIONS, RouteCapabilityEnum.MESSAGES),
        adapter_keys=MappingProxyType(
            {
                RuntimeAdapterChannel.CHAT_COMPLETIONS: ADAPTER_KEY_MOONSHOT_CHAT_COMPLETIONS,
                RuntimeAdapterChannel.MESSAGES_UNIFIED: ADAPTER_KEY_MOONSHOT_UNIFIED,
            }
        ),
        default_host_patterns=("api.moonshot.cn",),
        default_base_url="https://api.moonshot.cn/v1",
    ),
    # ----- Qwen / Tongyi (same bridge model as DeepSeek) -----
    ProviderRuntimeSpec(
        provider=ProviderEnum.QWEN,
        runtime="qwen_official",
        distributions=DISTRIBUTIONS_SERVER,
        status=RUNTIME_STATUS_ACTIVE,
        label="Qwen Official (DashScope)",
        label_zh="通义千问官方（百炼 DashScope）",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(RouteCapabilityEnum.CHAT_COMPLETIONS, RouteCapabilityEnum.MESSAGES),
        adapter_keys=MappingProxyType(
            {
                RuntimeAdapterChannel.CHAT_COMPLETIONS: ADAPTER_KEY_QWEN_CHAT_COMPLETIONS,
                RuntimeAdapterChannel.MESSAGES_UNIFIED: ADAPTER_KEY_QWEN_UNIFIED,
            }
        ),
        default_host_patterns=("dashscope.aliyuncs.com",),
        default_base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
    ),
    # ----- Z.ai / GLM (same bridge model as DeepSeek) -----
    ProviderRuntimeSpec(
        provider=ProviderEnum.ZAI,
        runtime="zai_official",
        distributions=DISTRIBUTIONS_SERVER,
        status=RUNTIME_STATUS_ACTIVE,
        label="Z.ai / GLM Official",
        label_zh="智谱 GLM 官方",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(RouteCapabilityEnum.CHAT_COMPLETIONS, RouteCapabilityEnum.MESSAGES),
        adapter_keys=MappingProxyType(
            {
                RuntimeAdapterChannel.CHAT_COMPLETIONS: ADAPTER_KEY_ZAI_CHAT_COMPLETIONS,
                RuntimeAdapterChannel.MESSAGES_UNIFIED: ADAPTER_KEY_ZAI_UNIFIED,
            }
        ),
        default_host_patterns=("open.bigmodel.cn",),
        default_base_url="https://open.bigmodel.cn/api/paas/v4",
    ),
    # ----- Xiaomi MiMo (native OpenAI Chat + Responses; /v1/messages via the
    # native Anthropic Messages endpoint ``<host>/anthropic/v1/messages``,
    # reusing ``GeneralMessagesAdapter`` + ``MIMO_MESSAGES_ENDPOINT_PROFILE``) -----
    ProviderRuntimeSpec(
        provider=ProviderEnum.MIMO,
        runtime="mimo_official",
        distributions=DISTRIBUTIONS_SERVER,
        status=RUNTIME_STATUS_ACTIVE,
        label="Xiaomi MiMo Official",
        label_zh="小米 MiMo 官方",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(
            RouteCapabilityEnum.CHAT_COMPLETIONS,
            RouteCapabilityEnum.RESPONSES,
            RouteCapabilityEnum.MESSAGES,
        ),
        adapter_keys=MappingProxyType(
            {
                RuntimeAdapterChannel.CHAT_COMPLETIONS: ADAPTER_KEY_OPENAI_CHAT_COMPLETIONS,
                RuntimeAdapterChannel.RESPONSES: ADAPTER_KEY_OPENAI_RESPONSES,
                RuntimeAdapterChannel.MESSAGES_UNIFIED: ADAPTER_KEY_MIMO_MESSAGES,
            }
        ),
        default_host_patterns=("api.xiaomimimo.com",),
        default_base_url="https://api.xiaomimimo.com/v1",
    ),
    # ----- MiniMax native OpenAI-compatible APIs -----
    ProviderRuntimeSpec(
        provider=ProviderEnum.MINIMAX,
        runtime="minimax_official",
        distributions=DISTRIBUTIONS_SERVER,
        status=RUNTIME_STATUS_ACTIVE,
        label="MiniMax Official",
        label_zh="MiniMax 官方",
        auth_style=AUTH_STYLE_BEARER,
        endpoints=(
            RouteCapabilityEnum.CHAT_COMPLETIONS,
            RouteCapabilityEnum.RESPONSES,
            RouteCapabilityEnum.MESSAGES,
        ),
        adapter_keys=MappingProxyType(
            {
                RuntimeAdapterChannel.CHAT_COMPLETIONS: ADAPTER_KEY_MINI_MAX_CHAT_COMPLETIONS,
                RuntimeAdapterChannel.RESPONSES: ADAPTER_KEY_MINI_MAX_RESPONSES,
                RuntimeAdapterChannel.MESSAGES: ADAPTER_KEY_MINI_MAX_MESSAGES,
            }
        ),
        default_host_patterns=("api.minimaxi.com", "api.minimax.io"),
        default_base_url="https://api.minimaxi.com",
    ),
)


# ---------------------------------------------------------------------------
# Helper / validator re-exports
# ---------------------------------------------------------------------------
#
# Lookup helpers and the catalogue self-validator live in sibling
# modules to keep this file focused on the row data and the dataclass
# shape (LLM 工程化规范 §2.2 file-size guideline). Re-export the
# canonical names so consumers keep one stable import path.

from stabledge_mh.providers.llm.provider_runtime_catalog_lookup import (  # noqa: E402
    active_specs,
    all_specs,
    is_active_runtime,
    lookup,
    lookup_active,
    runtime_options,
)
from stabledge_mh.providers.llm.provider_runtime_catalog_validation import (  # noqa: E402, F401
    ProviderRuntimeCatalogError,
    validate_catalog,
)

__all__ = [
    # Vocabulary re-exports (single-source: app/config/llm_constants.py
    # and provider-specific constants.py files; surfaced here so
    # callers tracking "what the catalog supports" have one import.)
    "AUTH_STYLE_AZURE_API_KEY",
    "AUTH_STYLE_BEARER",
    "AUTH_STYLE_X_API_KEY",
    "RUNTIME_AUTH_STYLES",
    "RUNTIME_LLM_ROUTE_CAPABILITIES",
    "RUNTIME_STATUSES",
    "RUNTIME_STATUS_ACTIVE",
    "RUNTIME_STATUS_INACTIVE",
    # Adapter-instance keys (re-exported from provider constants.py).
    "ADAPTER_KEY_ANTHROPIC_CHAT_COMPLETIONS",
    "ADAPTER_KEY_ANTHROPIC_FILES",
    "ADAPTER_KEY_ANTHROPIC_MESSAGES",
    "ADAPTER_KEY_ARK_CHAT_COMPLETIONS",
    "ADAPTER_KEY_ARK_MESSAGES",
    "ADAPTER_KEY_ARK_RESPONSES",
    "ADAPTER_KEY_CODEX_COMPLETIONS",
    "ADAPTER_KEY_CODEX_RESPONSES",
    "ADAPTER_KEY_DEEPSEEK_CHAT_COMPLETIONS",
    "ADAPTER_KEY_DEEPSEEK_UNIFIED",
    "ADAPTER_KEY_GEMINI_COMPLETIONS",
    "ADAPTER_KEY_GENERAL_COMPLETIONS",
    "ADAPTER_KEY_GENERAL_MESSAGES",
    "ADAPTER_KEY_GENERAL_RESPONSES",
    "ADAPTER_KEY_MIMO_MESSAGES",
    "ADAPTER_KEY_MOONSHOT_CHAT_COMPLETIONS",
    "ADAPTER_KEY_MOONSHOT_UNIFIED",
    "ADAPTER_KEY_OPENAI_CHAT_COMPLETIONS",
    "ADAPTER_KEY_OPENAI_FILES",
    "ADAPTER_KEY_OPENAI_RESPONSES",
    "ADAPTER_KEY_QWEN_CHAT_COMPLETIONS",
    "ADAPTER_KEY_QWEN_UNIFIED",
    "ADAPTER_KEY_TRAFFIC_RELAY_COMPLETIONS",
    "ADAPTER_KEY_ZAI_CHAT_COMPLETIONS",
    "ADAPTER_KEY_ZAI_UNIFIED",
    # Catalog primitives.
    "PROVIDER_RUNTIME_CATALOG",
    "ProviderRuntimeSpec",
    # Helpers.
    "active_specs",
    "all_specs",
    "is_active_runtime",
    "lookup",
    "lookup_active",
    "runtime_options",
    "validate_catalog",
    "ProviderRuntimeCatalogError",
]
