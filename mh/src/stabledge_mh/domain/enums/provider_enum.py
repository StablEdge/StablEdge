# Provider enum and the canonical capability membership tables.
#
# - ``ProviderEnum``: the closed set of providers model-hub currently
#   knows about. Adding a new provider here is the first step of
#   onboarding it.
# - The capability provider sets below answer "which providers serve
#   capability X" for the route-dispatch tables in
#   ``ProviderAdapterRouter`` (text) and
#   ``ImageProviderAdapterRouter`` (image). These sets are the *single
#   source of truth* for membership; route tables must derive from them
#   instead of redeclaring providers inline.
# - ``CAPABILITY_PROVIDERS_MAP`` keys the sets by
#   ``RouteCapabilityEnum`` so consistency tests can iterate without
#   string magic. See ``tests/unit/test_provider_capability_consistency.py``.
#
# ---------------------------------------------------------------------------
# 域归属一览（按下方 capability frozenset 推导而来；本节为注释，**不参与
# 运行时校验**，唯一目的是给读者/运维一个可信的"品牌名 ↔ enum value ↔
# 所属域"对照表，避免再次发生"运维以为 Kimi 的 provider 字符串就是 'kimi'，
# 智谱 GLM 就是 'glm'"这种把脏值写进 model_config 的事故）。
# ---------------------------------------------------------------------------
# enum value         | 品牌/中文名      | LLM 域              | 图片域
# -------------------|------------------|---------------------|-----------------------
# openai             | OpenAI            | chat/responses/files | image_generation/vision
# anthropic          | Anthropic         | messages/files       | image_vision
# deepseek           | DeepSeek          | chat/messages(unified-completions) | —
# moonshot           | Kimi (Moonshot)   | chat/messages(unified-completions) | —
# zai                | 智谱 GLM (Z.ai)   | chat/messages        | —
# ark                | 火山方舟/豆包     | chat/responses/messages | —
# qwen               | 通义千问 (Qwen)   | chat/messages(unified-completions) | —
# minimax            | MiniMax           | chat/responses/messages/files | —
# general_completions| OpenAI Chat Completions 基准 | messages(unified) | —
# general_responses  | OpenAI Responses 基准 | messages(unified) | —
# general_messages   | Anthropic Messages 基准 | messages(unified) | —
# codex              | Codex（OpenAI Responses 逆向网关）| messages(unified) | —
# codex-completions  | Codex Relay（OpenAI Chat Completions）| messages(unified) | —
# traffic-relay      | Traffic Relay（/v1/relay + Chat Completions）| messages(unified) | —
# mimo               | Xiaomi MiMo       | chat/responses/messages(unified) | —
# simpletest_messages| Simpletest Claude Relay | messages(unified) | —
# gemini_completions | Gemini Relay（OpenAI Chat Completions）| messages(unified) | —
# tencent_tokenhub   | 腾讯 TokenHub（混元，Anthropic Messages）| messages(unified) | —
# volcengine         | 火山引擎 Seedream | —                    | image_generation/edit/vision
# azure_openai       | Azure OpenAI      | —                    | image_generation/edit
# vertex_ai          | Vertex AI (Gemini)| —                    | image_generation/edit
#
# 语音域（ASR）：归属由 ``app/providers/asr/<provider>/models/*.yaml`` 与
# ``AsrProviderAdapterRouter`` 的装配表决定，不在下方 frozenset 中。
# enum value | 品牌/中文名             | 语音域接口
# -----------|-------------------------|------------------------------------------
# funasr     | FunASR（自部署）       | asr_text/asr_text_spk/asr_text_spk_time
# qwen       | Qwen3-ASR（自部署）    | asr_text（OpenAI 兼容 /audio/transcriptions）
# openai     | Whisper（自部署）      | asr_text（OpenAI 兼容 /audio/transcriptions）
# zai        | 智谱 GLM-ASR（云端）    | asr_text（OpenAI 兼容 /audio/transcriptions）
#
# 当 admin 管理面想要"按域筛 provider 下拉清单"时：
#   * **绝对不要在 admin backend 里另起一份 _LLM_PROVIDER_OPTIONS 这种
#     硬编码常量** —— 那曾经是本次事故的直接原因（admin 把 ``Kimi`` 的
#     value 硬编码成 ``"kimi"``，写进 ``model_config.provider`` 后
#     ``ProviderEnum("kimi")`` 抛 ValueError，整个 LLM 路由失效）。
#   * 应该消费下方 ``CHAT_COMPLETIONS_PROVIDERS ∪ MESSAGES_PROVIDERS ∪
#     RESPONSES_PROVIDERS ∪ FILES_PROVIDERS`` 作为 "LLM 域 provider"，
#     消费 ``IMAGE_GENERATION_PROVIDERS ∪ IMAGE_EDIT_PROVIDERS ∪
#     IMAGE_VISION_PROVIDERS`` 作为 "图片域 provider"。
#   * 跨域 provider（``openai`` / ``anthropic`` / ``volcengine``）会
#     自然出现在两个域里——这是事实，不是 bug，不要试图去重。
#
# 关于"是否要把 ProviderEnum 物理拆成 LLMProviderEnum / ImageProviderEnum"
# 的决策：当前结论是
# **保持单一 ProviderEnum + 注释/frozenset 表达域归属**，理由：
#   1. 跨域 provider 真实存在，强拆会强制重复定义且失去类型共享；
#   2. 现有 200+ 处 ``ProviderEnum(row.provider)`` 反序列化点和 adapter
#      签名都依赖单一 enum 类型，强拆将连锁触发 ``ProviderCredential``
#      字段类型降级、跨域统计聚合桥接、provider_api_key 表加 domain 列等
#      多米诺改动；
#   3. 域归属信息靠下方 frozenset 已经表达（capability 即 domain 的子集）。
from enum import Enum
from types import MappingProxyType
from typing import Mapping

from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum


class ProviderEnum(str, Enum):
    # 成员顺序保持稳定（删除/重排会破坏依赖 ``list(ProviderEnum)`` 顺序
    # 的测试 fixture 与 admin discovery 输出排序）。新增 provider 一律
    # 追加到末尾，并同步更新文件顶部 docstring 的"域归属一览"表。
    #
    # 每行注释中 [LLM] / [IMAGE] / [LLM+IMAGE] 是**仅供阅读**的域标签，
    # 实际归属仍以下方 frozenset 为准（capability 集合是运行时唯一真相）。

    OPENAI = "openai"  # [LLM] OpenAI
    ANTHROPIC = "anthropic"  # [LLM] Anthropic Claude
    DEEPSEEK = "deepseek"  # [LLM]       DeepSeek
    MOONSHOT = "moonshot"  # [LLM]       品牌名 = "Kimi"（千万不要在配置里写 "kimi"）
    ZAI = "zai"  # [LLM]       品牌名 = "智谱 GLM" / "Z.ai"（千万不要写 "glm" / "zhipu"）
    ARK = "ark"  # [LLM]       火山方舟 / 豆包 (字节)
    QWEN = "qwen"  # [LLM]       通义千问 (阿里)
    MINIMAX = "minimax"  # [LLM]       MiniMax
    GENERAL_COMPLETIONS = "general_completions"  # [LLM] OpenAI Chat Completions 基准
    GENERAL_RESPONSES = "general_responses"  # [LLM] OpenAI Responses 基准
    GENERAL_MESSAGES = "general_messages"  # [LLM] Anthropic Messages 基准
    VOLCENGINE = "volcengine"  # [IMAGE]     火山引擎 Seedream（与 ARK 同公司但走图片域）
    AZURE_OPENAI = "azure_openai"  # [IMAGE]     Azure OpenAI（目前仅图片域，未来若接入 chat 需同步更新本注释 + 加入 CHAT_COMPLETIONS_PROVIDERS）
    VERTEX_AI = "vertex_ai"  # [IMAGE]     Vertex AI Gemini image preview
    CODEX = "codex"  # [LLM]       Codex（OpenAI Responses 逆向网关；/v1/messages 经 general_responses 桥接）
    CODEX_COMPLETIONS = (
        "codex-completions"  # [LLM] Codex Relay（独立 OpenAI Chat Completions adapter）
    )
    SEEDANCE = "seedance"  # [VIDEO] Doubao Seedance video generation
    KLING = "kling"  # [VIDEO] Kling (可灵) video generation
    VEO3 = "veo3"  # [VIDEO] Google Vertex AI Veo 3 video generation
    TRAFFIC_RELAY = "traffic-relay"  # [LLM] Traffic Relay universal endpoint
    MIMO = "mimo"  # [LLM] Xiaomi MiMo（OpenAI Chat/Responses 兼容）
    SIMPLETEST_MESSAGES = (
        "simpletest_messages"  # [LLM] Simpletest Claude Relay（Anthropic Messages）
    )
    GEMINI_COMPLETIONS = (
        "gemini_completions"  # [LLM] Gemini Relay（OpenAI Chat Completions + Gemini schema）
    )
    TENCENT_TOKENHUB = "tencent_tokenhub"  # [LLM] 腾讯 TokenHub 混元（Anthropic Messages）
    FUNASR = "funasr"  # [ASR] FunASR 语音识别（自部署服务）


# OpenAI-compatible vendors: those that speak the OpenAI ``/v1/chat/completions``
# and ``/v1/responses`` shape on the wire and can therefore reuse the OpenAI
# adapter family. Membership here decides chat / responses / files routing
# unless explicitly overridden by another set.
#
# DeepSeek is intentionally **not** in this set even though its
# ``/chat/completions`` is OpenAI-compatible: DeepSeek does **not** offer
# OpenAI ``/responses`` / ``/files`` surfaces and its ``/v1/messages``
# traffic is bridged through the unified ``general_completions`` LLM
# adapter (see ``OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS``), so we
# register it directly in ``CHAT_COMPLETIONS_PROVIDERS`` below to avoid
# leaking it into responses / files / Anthropic messages routes.
OPENAI_COMPATIBLE_PROVIDERS: frozenset[ProviderEnum] = frozenset(
    {
        ProviderEnum.OPENAI,
        ProviderEnum.MINIMAX,
        # Qwen 已迁移到 unified-completions 路径
        # （``OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS``），其
        # ``/v1/chat/completions`` 通过 ``QwenChatCompletionsAdapter`` 处理，
        # ``/v1/responses`` / ``/v1/files`` 不在首版范围。
        # 从此 frozenset 移除可避免
        # 把 Qwen 拉回 ``RESPONSES_PROVIDERS`` / ``FILES_PROVIDERS``。
    }
)

# Providers whose API key format is OpenAI-compatible at the **credential
# pool** level (Bearer ``sk-…``-style keys), even though the **routing**
# table for them is NOT auto-derived from ``OPENAI_COMPATIBLE_PROVIDERS``.
# ``ApiKeySelector`` consults this set (NOT ``OPENAI_COMPATIBLE_PROVIDERS``)
# to decide whether a provider that has no rows in ``provider_api_key``
# can fall back to the shared ``provider=openai`` pool with a per-row
# ``base_url`` pointing at DeepSeek / Qwen / etc.
#
# DeepSeek belongs here because operators commonly store one
# ``provider=openai`` row whose ``base_url`` routes to
# ``https://api.deepseek.com/v1`` instead of provisioning a dedicated
# ``provider=deepseek`` row. Adding it to ``OPENAI_COMPATIBLE_PROVIDERS``
# itself would also pull DeepSeek into ``RESPONSES_PROVIDERS`` /
# ``FILES_PROVIDERS`` / ``MESSAGES_PROVIDERS``-via-Anthropic, which is
# the bug class we want to avoid in the first place. Keep the two
# semantics decoupled.
OPENAI_COMPATIBLE_KEY_POOL_PROVIDERS: frozenset[ProviderEnum] = OPENAI_COMPATIBLE_PROVIDERS | {
    ProviderEnum.DEEPSEEK,
    ProviderEnum.QWEN,
}

# Anthropic-compatible vendors: those that speak the Anthropic
# ``/v1/messages`` shape and can therefore reuse the Anthropic Messages
# adapter. Membership decides ``route_messages`` dispatch.
#
# DeepSeek also exposes an Anthropic-compatible endpoint
# (``https://api.deepseek.com/anthropic``) but the first release of the
# DeepSeek provider runtime intentionally consumes only the
# ``/chat/completions`` surface so the gateway has a single source of
# truth for ``reasoning_content`` / tool / KV Cache behaviour. The
# Anthropic API surface is a deliberate follow-up PR.
ANTHROPIC_MESSAGES_PROVIDERS: frozenset[ProviderEnum] = frozenset(
    {
        ProviderEnum.ANTHROPIC,
        ProviderEnum.MINIMAX,
        # Qwen 已迁移到 unified-completions 路径
        # （``OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS``）；
        # ``/v1/messages`` 流量通过 ``QwenLlmAdapter`` 桥接，
        # 不再走 Anthropic Messages adapter。
    }
)
# ZAI 已迁移到 unified-completions 路径（``OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS``）；
# 这里保留 ``ZAI_MESSAGES_PROVIDERS`` 为空集合是历史 import 兼容位，
# 当前不参与 ``MESSAGES_PROVIDERS`` 合并。``/v1/messages`` 流量通过
# ``ZaiLlmAdapter`` 桥接，``/v1/chat/completions`` 通过
# ``ZAIChatCompletionsAdapter`` 处理。
ZAI_MESSAGES_PROVIDERS: frozenset[ProviderEnum] = frozenset()
# Moonshot 已迁移到 unified-completions 路径（``OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS``）；
# 这里保留 ``MOONSHOT_MESSAGES_PROVIDERS`` 为空集合是历史 import 兼容位，
# 当前不参与 ``MESSAGES_PROVIDERS`` 合并。
MOONSHOT_MESSAGES_PROVIDERS: frozenset[ProviderEnum] = frozenset()
ARK_MESSAGES_PROVIDERS: frozenset[ProviderEnum] = frozenset({ProviderEnum.ARK})

# ---------------------------------------------------------------------------
# Per-capability provider sets (RouteCapabilityEnum keyed)
# ---------------------------------------------------------------------------
# These are derived from the OpenAI / Anthropic compatibility sets but
# kept as standalone bindings so consumers can read one capability at a
# time without re-deriving the union. The provider-adapter routers must
# build their dispatch tables from these sets, not from inline literals.

CHAT_COMPLETIONS_PROVIDERS: frozenset[ProviderEnum] = OPENAI_COMPATIBLE_PROVIDERS | {
    ProviderEnum.ANTHROPIC,
    ProviderEnum.ARK,
    ProviderEnum.DEEPSEEK,
    ProviderEnum.MIMO,
    ProviderEnum.MOONSHOT,
    ProviderEnum.QWEN,
    ProviderEnum.ZAI,
}
RESPONSES_PROVIDERS: frozenset[ProviderEnum] = OPENAI_COMPATIBLE_PROVIDERS | {
    ProviderEnum.ARK,
    ProviderEnum.MIMO,
}
MESSAGES_PROVIDERS: frozenset[ProviderEnum] = (
    ANTHROPIC_MESSAGES_PROVIDERS | ARK_MESSAGES_PROVIDERS
    # Moonshot / ZAI intentionally **not** in this set: their ``/v1/messages``
    # traffic is bridged through ``OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS``
    # → ``MoonshotLlmAdapter`` / ``ZaiLlmAdapter``. See provider_enum
    # docstring "域归属一览" and ``ZAI_MESSAGES_PROVIDERS`` doc above.
)
FILES_PROVIDERS: frozenset[ProviderEnum] = OPENAI_COMPATIBLE_PROVIDERS | {ProviderEnum.ANTHROPIC}

# Providers whose ``/v1/messages`` calls are bridged through the unified
# ``general_completions`` LLM adapter (``LlmRequest`` → OpenAI Chat
# Completions → ``LlmResult`` → ``MessagesResult``). Concrete
# OpenAI-Chat-only vendors join this set after copying
# ``app/providers/llm/general_completions/`` into their own provider
# directory and registering an ``llm_adapter.py`` that implements
# ``BaseLlmAdapter``. Once registered, ``MessagesApplicationService``
# dispatches their messages traffic via
# ``_create_via_general_completions`` instead of provider-local
# ``messages_adapter`` or the OpenAI Responses bridge.
#
# Current members:
#   * ``MOONSHOT``: routed via ``MoonshotLlmAdapter``
#     (``app/providers/llm/moonshot/llm_adapter.py``) which derives from
#     the general_completions paradigm and audits Kimi-specific fields
#     (``thinking`` / ``partial`` / ``response_format`` / ``prompt_cache_key``
#     / ``safety_identifier`` / ``tools.strict``). Multimodal input is
#     rejected at adapter entry; see ``docs/7.Files upload.md`` for the
#     follow-up Files Upload PR.
#   * ``DEEPSEEK``: routed via ``DeepSeekLlmAdapter``
#     (``app/providers/llm/deepseek/llm_adapter.py``) which derives from
#     the general_completions paradigm and audits DeepSeek-specific
#     fields (``thinking`` / ``reasoning_effort`` / ``user_id`` /
#     ``response_format`` / ``prompt_cache_hit_tokens`` /
#     ``prompt_cache_miss_tokens``). Multimodal input is rejected at
#     adapter entry; multimodal input and the Anthropic API are
#     follow-ups.
#   * ``QWEN``: routed via ``QwenLlmAdapter``
#     (``app/providers/llm/qwen/llm_adapter.py``) which derives from
#     the general_completions paradigm and audits Qwen-specific fields
#     (``enable_thinking`` / ``thinking_budget`` / ``preserve_thinking``
#     / ``reasoning_content`` / ``max_tokens``). Multimodal image
#     understanding (base64 + URL ``image_url``) IS in scope; vendor
#     ``/v1/files`` / ``fileid://`` / ``enable_search`` / video / audio
#     are deliberate follow-up items.
#   * ``ZAI``: routed via ``ZaiLlmAdapter``
#     (``app/providers/llm/zai/llm_adapter.py``) which derives from the
#     general_completions paradigm and audits ZAI-specific fields
#     (``thinking={"type":"enabled","clear_thinking":bool}`` /
#     ``reasoning_content`` / ``finish_reason ∈ {sensitive, network_error,
#     model_context_window_exceeded}`` / ``max_tokens`` / ``request_id``
#     / ``user_id`` / business error codes ``1000-1313``). Multimodal
#     (image / video / file / audio) is **rejected with audit tags**;
#     ``web_search`` / ``retrieval`` / MCP tools / ``tool_stream`` / ZAI
#     SDK / Responses API are deliberate first-version exclusions.
#   * ``CODEX``: routed via the shared ``GeneralResponsesAdapter``
#     (``app/providers/llm/general_responses/``). Codex is a reverse
#     gateway that speaks the OpenAI **Responses** wire, so its
#     ``/v1/messages`` traffic bridges through ``route_llm`` →
#     ``GeneralResponsesAdapter`` (which already maps Anthropic ``tools``
#     ↔ Responses ``function_call`` ↔ ``tool_use``), NOT through the
#     Chat Completions ``GeneralCompletionsAdapter``. The set name is
#     historical ("chat completions") but its real contract is "bridged
#     via a ``BaseLlmAdapter`` through ``route_llm``", which the
#     ``GENERAL_RESPONSES`` member already establishes. Codex carries no
#     native ``/v1/chat/completions`` / ``/v1/responses`` public surface,
#     so it is intentionally absent from ``CHAT_COMPLETIONS_PROVIDERS`` /
#     ``RESPONSES_PROVIDERS``.
#   * ``CODEX_COMPLETIONS``: the relay gateway speaks OpenAI **Chat
#     Completions**, not Responses. Its Anthropic-shaped ``/v1/messages``
#     traffic therefore uses the independent ``CodexCompletionsAdapter``
#     package so native ``tool_calls`` map to structured ``tool_use`` blocks
#     and relay-specific URL/protocol differences stay isolated.
#   * ``GEMINI_COMPLETIONS``: Gemini behind an OpenAI Chat Completions
#     relay. Shares the ``CodexCompletionsAdapter`` wire handling; the
#     request builder rewrites tool schemas to Gemini's ``Schema`` subset.
#   * ``TRAFFIC_RELAY``: wraps Chat Completions payloads in the provider's
#     universal ``{model, payload}`` envelope and posts to ``/v1/relay``.
#   * ``TENCENT_TOKENHUB``: Tencent TokenHub (Hunyuan) speaks Anthropic
#     Messages natively, so it reuses the ``GeneralMessagesAdapter``.
OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS: frozenset[ProviderEnum] = frozenset(
    {
        ProviderEnum.GENERAL_COMPLETIONS,
        ProviderEnum.GENERAL_RESPONSES,
        ProviderEnum.GENERAL_MESSAGES,
        ProviderEnum.MOONSHOT,
        ProviderEnum.DEEPSEEK,
        ProviderEnum.QWEN,
        ProviderEnum.ZAI,
        ProviderEnum.CODEX,
        ProviderEnum.CODEX_COMPLETIONS,
        ProviderEnum.MIMO,
        ProviderEnum.SIMPLETEST_MESSAGES,
        ProviderEnum.GEMINI_COMPLETIONS,
        ProviderEnum.TRAFFIC_RELAY,
        ProviderEnum.TENCENT_TOKENHUB,
    }
)

# Image generation providers. Membership is independent from text routing
# tables; the image domain ships its own ImageProviderAdapterRouter (see
# ``services/image_provider_adapter_router.py``). A provider joins the set
# together with its adapter: membership here gates runtime routing so
# callers never receive a 5xx for "model resolves but no adapter".
IMAGE_GENERATION_PROVIDERS: frozenset[ProviderEnum] = frozenset(
    {
        ProviderEnum.OPENAI,
        ProviderEnum.VOLCENGINE,
        ProviderEnum.AZURE_OPENAI,
        ProviderEnum.VERTEX_AI,
    }
)

# Image edit. ``/v1/image/edits`` returns the real adapter response when
# ``model`` resolves to a provider of this set, and falls back to
# ``CAPABILITY_NOT_IMPLEMENTED`` (HTTP 501) when ``model`` resolves to a
# provider not yet in it.
IMAGE_EDIT_PROVIDERS: frozenset[ProviderEnum] = frozenset(
    {
        ProviderEnum.AZURE_OPENAI,
        ProviderEnum.VERTEX_AI,
        # Volcengine image edits use the same Volcengine
        # ``/api/v3/images/generations`` REST endpoint; the adapter
        # toggles between text-to-image, image-to-image, multi-image
        # fusion, and multi-reference group generation through the
        # ``image`` and ``sequential_image_generation`` body fields
        # rather than separate URLs.
        ProviderEnum.VOLCENGINE,
    }
)

# Image vision (image understanding). Provider list is forward-looking;
# the route is reserved (``POST /v1/image/vision``) and currently
# returns ``CAPABILITY_NOT_IMPLEMENTED`` (HTTP 501) regardless of model.
IMAGE_VISION_PROVIDERS: frozenset[ProviderEnum] = frozenset(
    {
        ProviderEnum.OPENAI,
        ProviderEnum.ANTHROPIC,
        ProviderEnum.VOLCENGINE,
    }
)

# Backward-compatible alias for the pre-D2 name. Existing imports
# (``from app.domain.enums.provider_enum import VISION_PROVIDERS``)
# continue to resolve to the same frozenset; new code should import
# ``IMAGE_VISION_PROVIDERS``.
VISION_PROVIDERS: frozenset[ProviderEnum] = IMAGE_VISION_PROVIDERS

# ---------------------------------------------------------------------------
# Capability -> providers mapping
# ---------------------------------------------------------------------------
# Read by adapter routers and consistency tests. The mapping is
# ``MappingProxyType`` to make it immutable at import time; mutating it
# would silently break route dispatch.
CAPABILITY_PROVIDERS_MAP: Mapping[RouteCapabilityEnum, frozenset[ProviderEnum]] = MappingProxyType(
    {
        RouteCapabilityEnum.CHAT_COMPLETIONS: CHAT_COMPLETIONS_PROVIDERS,
        RouteCapabilityEnum.RESPONSES: RESPONSES_PROVIDERS,
        RouteCapabilityEnum.MESSAGES: MESSAGES_PROVIDERS,
        RouteCapabilityEnum.FILES: FILES_PROVIDERS,
        RouteCapabilityEnum.IMAGE_GENERATION: IMAGE_GENERATION_PROVIDERS,
        RouteCapabilityEnum.IMAGE_EDIT: IMAGE_EDIT_PROVIDERS,
        RouteCapabilityEnum.IMAGE_VISION: IMAGE_VISION_PROVIDERS,
    }
)
