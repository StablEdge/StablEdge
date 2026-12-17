"""Form schemas of the Me core: ``provider-types`` and ``pricing-schema`` (§3.4, §3.5).

Both follow contract v0.2 §1.1: a flat JSON Schema 2020-12 subset with the
``x-*`` rendering hints, texts in zh-CN or en-US. Everything is derived from
data (runtime catalogue rows, the validator's field tables), never from a
per-provider branch, so a new runtime row shows up without code here.

Me differences to the team contract:

* ``key_schema`` carries ``key_ref`` (a keychain reference), never a secret;
* ``model_schema`` has no price fields: prices are the model's ``pricing``
  sub-object, described per modality by ``GET /v1/config/pricing-schema``;
* nested fields the flat subset cannot express (``thinking_efforts``,
  ``context_gradient``, ``time_bands``, ``pricing_table``, ``dimension_multipliers``) are
  listed in ``x-file-only``: written through the document / the file, kept
  untouched by form edits that do not send them.
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.sampling_policy_enum import SamplingPolicy
from stabledge_mh.domain.enums.tool_schema_policy_enum import ToolSchemaPolicy
from stabledge_mh.lite.capability_fields import INPUT_MODALITIES
from stabledge_mh.lite.config_loader import (
    KEY_REF_RE,
    LLM_INT_RANGES,
    MODALITY_PRICING_MODES,
    NOTE_MAX,
    PRICE_MAX_DECIMALS,
    PRICING_MODE_FIELDS,
    REASONING_SURFACES,
    THINKING_DISPLAYS,
    default_auth_style,
)
from stabledge_mh.lite.config_model import AUTH_STYLE_BEARER, AUTH_STYLE_NONE, AUTH_STYLE_X_API_KEY
from stabledge_mh.lite.constants import (
    CONFIG_FORM_SCHEMA_VERSION,
    DEFAULT_DISPLAY_CURRENCY,
    LOCALE_EN_US,
    LOCALE_ZH_CN,
    MODALITIES,
    MODALITY_LLM,
    MODALITY_VOICE,
)
from stabledge_mh.lite.media_types import (
    MEDIA_AUTH_LABELS,
    MEDIA_CONCURRENCY_RANGE,
    MEDIA_DEFAULT_CONCURRENCY,
    MEDIA_DEFAULT_TIMEOUT_SECONDS,
    MEDIA_NOTES_MAX,
    MEDIA_PROVIDER_MODEL_MAX,
    MEDIA_TIMEOUT_RANGE,
    MEDIA_TYPE_CATALOG,
    MediaTypeSpec,
    catalog_models,
    declared_base_url,
    media_type_spec,
)
from stabledge_mh.lite.voice_types import (
    VOICE_CONCURRENCY_RANGE,
    VOICE_NOTES_MAX,
    VOICE_PROVIDER_MODEL_MAX,
    VOICE_TIMEOUT_RANGE,
    VOICE_TYPE_CATALOG,
    VoiceTypeSpec,
    voice_type_spec,
)
from stabledge_mh.providers.llm.general_completions.constants import ADAPTER_KEY_GENERAL_COMPLETIONS
from stabledge_mh.providers.llm.general_messages.constants import ADAPTER_KEY_GENERAL_MESSAGES
from stabledge_mh.providers.llm.general_responses.constants import ADAPTER_KEY_GENERAL_RESPONSES
from stabledge_mh.providers.llm.provider_runtime_catalog import ProviderRuntimeSpec
from stabledge_mh.providers.llm.provider_runtime_catalog_lookup import active_specs
from stabledge_mh.providers.llm.runtime_adapter_channels import (
    RUNTIME_CHANNEL_CAPABILITY,
    RuntimeAdapterChannel,
)

PROTOCOL_ANTHROPIC_MESSAGES = "anthropic_messages"
PROTOCOL_OPENAI_RESPONSES = "openai_responses"
PROTOCOL_OPENAI_CHAT = "openai_chat_completions"
# Generic (protocol-level, vendor-free) adapters behind ``MESSAGES_UNIFIED``.
_UNIFIED_ADAPTER_PROTOCOL: dict[str, str] = {
    ADAPTER_KEY_GENERAL_MESSAGES: PROTOCOL_ANTHROPIC_MESSAGES,
    ADAPTER_KEY_GENERAL_RESPONSES: PROTOCOL_OPENAI_RESPONSES,
    ADAPTER_KEY_GENERAL_COMPLETIONS: PROTOCOL_OPENAI_CHAT,
}
_PUBLIC_ENDPOINTS: tuple[str, ...] = ("messages", "chat_completions", "responses")
_PRICING_MODE_ORDER: tuple[str, ...] = ("per_token", "per_image", "per_second", "per_request")
_PRICING_FILE_ONLY: frozenset[str] = frozenset(
    {"context_gradient", "time_bands", "pricing_table", "dimension_multipliers"}
)
_DECIMAL_PATTERN = rf"^[0-9]+(\.[0-9]{{1,{PRICE_MAX_DECIMALS}}})?$"
_CURRENCY_PATTERN = "^[A-Z]{3}$"
_TIMEOUT_SECONDS_RANGE = (5, 900)

Text = tuple[str, str]  # (zh-CN, en-US)


def resolve_locale(accept_language: str | None) -> str:
    """First language tag decides: ``zh*`` -> zh-CN, anything else -> en-US (contract §0.2)."""
    if not accept_language:
        return LOCALE_EN_US
    first = accept_language.split(",", 1)[0].split(";", 1)[0].strip().lower()
    return LOCALE_ZH_CN if first.startswith("zh") else LOCALE_EN_US


def _t(text: Text, locale: str) -> str:
    return text[0] if locale == LOCALE_ZH_CN else text[1]


def _groups(locale: str, *items: tuple[str, Text]) -> list[dict[str, str]]:
    return [{"key": key, "title": _t(title, locale)} for key, title in items]


# ----- provider-types -----

_GROUP_BASIC: Text = ("基本信息", "Basic")
_GROUP_ADVANCED: Text = ("高级", "Advanced")
_GROUP_CAPABILITY: Text = ("能力", "Capabilities")
_GROUP_PRICES: Text = ("单价", "Unit prices")

_DESC_WITH_DEFAULT: Text = (
    "官方接口，服务地址可以不填，默认用 {url}。Key 只会发往你确认过的地址。",
    "Official API. The address may stay empty and defaults to {url}. "
    "Keys are only sent to addresses you approved.",
)
_DESC_WITHOUT_DEFAULT: Text = (
    "填写服务地址和 Key，模型名按上游文档填写。本机或内网服务可以选择不带鉴权。",
    "Enter the service address and a key; use the model names from the upstream docs. "
    "Local or private-network services may go without authentication.",
)
_AUTH_LABELS: dict[str, Text] = {
    AUTH_STYLE_BEARER: ("Authorization: Bearer", "Authorization: Bearer"),
    AUTH_STYLE_X_API_KEY: ("x-api-key", "x-api-key"),
    AUTH_STYLE_NONE: ("不带鉴权（仅本机或内网）", "None (local / private network only)"),
    **MEDIA_AUTH_LABELS,
}


def protocol_of(spec: ProviderRuntimeSpec) -> str:
    """Wire protocol the upstream speaks, read from the row's adapter keys.

    Rows that only bridge the unified ``/v1/messages`` declare a single
    ``MESSAGES_UNIFIED`` adapter; the protocol is the one that generic
    adapter speaks (an Anthropic-compatible row must offer ``x-api-key``).
    """
    unified = _UNIFIED_ADAPTER_PROTOCOL.get(
        spec.adapter_keys.get(RuntimeAdapterChannel.MESSAGES_UNIFIED, "")
    )
    if unified is not None:
        return unified
    channels = set(spec.adapter_keys)
    if RuntimeAdapterChannel.MESSAGES in channels:
        return PROTOCOL_ANTHROPIC_MESSAGES
    if RuntimeAdapterChannel.RESPONSES in channels and (
        RuntimeAdapterChannel.CHAT_COMPLETIONS not in channels
    ):
        return PROTOCOL_OPENAI_RESPONSES
    return PROTOCOL_OPENAI_CHAT


def _auth_choices(protocol: str) -> list[str]:
    if protocol == PROTOCOL_ANTHROPIC_MESSAGES:
        return [AUTH_STYLE_X_API_KEY, AUTH_STYLE_BEARER, AUTH_STYLE_NONE]
    return [AUTH_STYLE_BEARER, AUTH_STYLE_NONE]


def provider_schema(spec: ProviderRuntimeSpec, locale: str) -> dict[str, Any]:
    default_url = spec.default_base_url
    base_url: dict[str, Any] = {
        "type": "string",
        "format": "uri",
        "pattern": "^https?://",
        "maxLength": 500,
        "title": _t(("服务地址", "Base URL"), locale),
        "description": _t(
            (
                "到 /v1 为止，例如 https://api.example.com/v1",
                "Up to /v1, e.g. https://api.example.com/v1",
            ),
            locale,
        ),
        "x-placeholder": default_url or "https://api.example.com/v1",
        "x-group": "basic",
        "x-order": 10,
    }
    if default_url:
        base_url["default"] = default_url
    low, high = _TIMEOUT_SECONDS_RANGE
    properties: dict[str, Any] = {
        "base_url": base_url,
        "timeout_seconds": {
            "type": "integer",
            "minimum": low,
            "maximum": high,
            "title": _t(("超时（秒）", "Timeout (seconds)"), locale),
            "x-placeholder": str(high),
            "x-group": "advanced",
            "x-order": 20,
        },
    }
    if not default_url:
        # Official endpoints have one fixed header style; only self-named
        # servers (relays, local engines) get to choose.
        choices = _auth_choices(protocol_of(spec))
        properties["auth_style"] = {
            "type": "string",
            "enum": choices,
            "default": default_auth_style(spec.runtime),
            "x-enum-labels": {item: _t(_AUTH_LABELS[item], locale) for item in choices},
            "title": _t(("鉴权方式", "Authentication"), locale),
            "x-group": "advanced",
            "x-order": 10,
        }
    return {
        "type": "object",
        "x-groups": _groups(locale, ("basic", _GROUP_BASIC), ("advanced", _GROUP_ADVANCED)),
        "required": [] if default_url else ["base_url"],
        "properties": properties,
        # P-005: set by presets; an entry may override them in the file.
        # ``prompt_cache`` (cache durations the instance allows).
        # ``wire_rules`` (protocol deviations of the service).
        "x-file-only": ["thinking_switch", "effort_wire", "prompt_cache", "wire_rules"],
    }


_LLM_INT_TEXTS: dict[str, tuple[Text, int]] = {
    "context_window": (("上下文长度", "Context window"), 20),
    "max_output_tokens": (("最大输出", "Max output tokens"), 30),
    "timeout_ms": (("超时（毫秒）", "Timeout (ms)"), 40),
}
_LLM_BOOL_TEXTS: dict[str, tuple[Text, bool, int]] = {
    "is_multimodal": (("支持图片输入", "Image input"), False, 10),
    "supports_tools": (("支持工具调用", "Tool calling"), False, 15),
    "has_thinking": (("支持思考", "Thinking"), False, 20),
    "supports_thinking_disabled": (("可以关闭思考", "Thinking can be turned off"), False, 30),
    "thinking_forced": (("总是思考", "Always thinks"), False, 40),
    "default_thinking": (("默认开启思考", "Thinking on by default"), False, 50),
    "supports_temperature": (("支持 temperature", "Accepts temperature"), True, 60),
}


def _enum_field(
    values: frozenset[str] | list[str], title: Text, order: int, locale: str
) -> dict[str, Any]:
    return {
        "type": "string",
        "enum": sorted(values),
        "title": _t(title, locale),
        "x-group": "advanced",
        "x-order": order,
    }


def llm_model_schema(locale: str) -> dict[str, Any]:
    properties: dict[str, Any] = {
        "provider_model_name": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "title": _t(("上游模型名", "Upstream model name"), locale),
            "x-group": "basic",
            "x-order": 10,
        },
    }
    for key, (title, order) in _LLM_INT_TEXTS.items():
        low, high = LLM_INT_RANGES[key]
        properties[key] = {
            "type": "integer",
            "minimum": low,
            "maximum": high,
            "title": _t(title, locale),
            "x-group": "basic",
            "x-order": order,
        }
    for key, (title, default, order) in _LLM_BOOL_TEXTS.items():
        properties[key] = {
            "type": "boolean",
            "default": default,
            "title": _t(title, locale),
            "x-group": "capability",
            "x-order": order,
        }
    properties["input_modalities"] = {
        "type": ["array", "null"],
        "items": {"type": "string", "enum": sorted(INPUT_MODALITIES)},
        "uniqueItems": True,
        "title": _t(("输入类型", "Input types"), locale),
        "x-group": "capability",
        "x-order": 5,
    }
    properties["temperature"] = {
        "type": ["number", "null"],
        "minimum": 0,
        "maximum": 2,
        "title": _t(("默认 temperature", "Default temperature"), locale),
        "x-group": "advanced",
        "x-order": 10,
    }
    properties["reasoning_surface"] = _enum_field(
        REASONING_SURFACES, ("思考参数形式", "Reasoning surface"), 20, locale
    )
    properties["thinking_display"] = _enum_field(
        THINKING_DISPLAYS, ("思考内容展示", "Thinking display"), 30, locale
    )
    properties["sampling_policy"] = _enum_field(
        frozenset(item.value for item in SamplingPolicy),
        ("采样参数策略", "Sampling policy"),
        40,
        locale,
    )
    properties["tool_schema_policy"] = _enum_field(
        frozenset(item.value for item in ToolSchemaPolicy),
        ("工具 schema 策略", "Tool schema policy"),
        50,
        locale,
    )
    return {
        "type": "object",
        "x-groups": _groups(
            locale,
            ("basic", _GROUP_BASIC),
            ("capability", _GROUP_CAPABILITY),
            ("advanced", _GROUP_ADVANCED),
        ),
        "required": ["provider_model_name"],
        "properties": properties,
        # ``supports_chat`` (P-034) has no switch on the model page.
        "x-file-only": [
            "field_sources",
            "supports_chat",
            "thinking_efforts",
            # The provider's last listed price, written by the client.
            "upstream_pricing",
            "user_overrides",
            "wire_rules",
        ],
    }


def key_schema(locale: str) -> dict[str, Any]:
    return {
        "type": "object",
        "required": ["key_ref"],
        "properties": {
            "key_ref": {
                "type": "string",
                "pattern": KEY_REF_RE.pattern,
                "maxLength": 220,
                "readOnly": True,
                "title": _t(("Key 引用", "Key reference"), locale),
                "description": _t(
                    (
                        "钥匙串里的引用，例如 keychain:me-core/deepseek/1；明文由桌面写进钥匙串",
                        "Keychain reference such as keychain:me-core/deepseek/1; "
                        "the desktop stores the secret itself",
                    ),
                    locale,
                ),
                "x-placeholder": "keychain:me-core/<provider>/1",
                "x-order": 10,
            },
            "priority": {
                "type": "integer",
                "minimum": 0,
                "maximum": 1000,
                "default": 100,
                "title": _t(("优先级（小的先用）", "Priority (lower first)"), locale),
                "x-order": 20,
            },
            "enabled": {
                "type": "boolean",
                "default": True,
                "title": _t(("启用", "Enabled"), locale),
                "x-order": 30,
            },
        },
    }


def provider_type_item(spec: ProviderRuntimeSpec, locale: str) -> dict[str, Any]:
    protocol = protocol_of(spec)
    # The unified ``/v1/messages`` serves every type in the Me core (§11 Q2).
    served = (
        {item.value for item in spec.endpoints}
        | {"messages"}
        | {
            RUNTIME_CHANNEL_CAPABILITY[channel].value
            for channel in spec.adapter_keys
            if channel in RUNTIME_CHANNEL_CAPABILITY
        }
    )
    description = _DESC_WITH_DEFAULT if spec.default_base_url else _DESC_WITHOUT_DEFAULT
    label = spec.label_zh if locale == LOCALE_ZH_CN and spec.label_zh else spec.label
    return {
        "type": spec.runtime,
        "label": label,
        "description": _t(description, locale).format(url=spec.default_base_url or ""),
        "protocol": protocol,
        "endpoints": [name for name in _PUBLIC_ENDPOINTS if name in served],
        "modalities": [MODALITY_LLM],
        "default_base_url": spec.default_base_url,
        "default_auth_style": default_auth_style(spec.runtime),
        "provider_schema": provider_schema(spec, locale),
        "model_schema": llm_model_schema(locale),
        "key_schema": key_schema(locale),
        "schema_version": CONFIG_FORM_SCHEMA_VERSION,
    }


# ----- voice (speech recognition) types -----

_VOICE_ENDPOINT_ASR = "asr"
_DESC_VOICE: Text = (
    "语音识别服务。填写服务地址；不带鉴权时地址必须是本机或内网。Key 只会发往你确认过的地址。",
    "Speech recognition service. Enter its address; without authentication it must be a "
    "local or private-network address. Keys are only sent to addresses you approved.",
)


def voice_provider_schema(spec: VoiceTypeSpec, locale: str) -> dict[str, Any]:
    low, high = _TIMEOUT_SECONDS_RANGE
    properties: dict[str, Any] = {
        "base_url": {
            "type": "string",
            "format": "uri",
            "pattern": "^https?://",
            "maxLength": 500,
            "title": _t(("服务地址", "Base URL"), locale),
            "description": _t(
                ("例如 http://127.0.0.1:10095", "e.g. http://127.0.0.1:10095"), locale
            ),
            "x-placeholder": "http://127.0.0.1:10095",
            "x-group": "basic",
            "x-order": 10,
        },
        "timeout_seconds": {
            "type": "integer",
            "minimum": low,
            "maximum": high,
            "title": _t(("超时（秒）", "Timeout (seconds)"), locale),
            "description": _t(
                (
                    "模型可单独设超时；都不填时按 1800 秒",
                    "Models may set their own; 1800 s when neither is set",
                ),
                locale,
            ),
            "x-group": "advanced",
            "x-order": 20,
        },
    }
    if len(spec.auth_styles) > 1:
        properties["auth_style"] = {
            "type": "string",
            "enum": list(spec.auth_styles),
            "default": spec.default_auth_style,
            "x-enum-labels": {item: _t(_AUTH_LABELS[item], locale) for item in spec.auth_styles},
            "title": _t(("鉴权方式", "Authentication"), locale),
            "x-group": "advanced",
            "x-order": 10,
        }
    return {
        "type": "object",
        "x-groups": _groups(locale, ("basic", _GROUP_BASIC), ("advanced", _GROUP_ADVANCED)),
        "required": ["base_url"],
        "properties": properties,
    }


def voice_model_schema(spec: VoiceTypeSpec, locale: str) -> dict[str, Any]:
    timeout_low, timeout_high = VOICE_TIMEOUT_RANGE
    slots_low, slots_high = VOICE_CONCURRENCY_RANGE
    properties: dict[str, Any] = {
        "provider_model": {
            "type": "string",
            "minLength": 1,
            "maxLength": VOICE_PROVIDER_MODEL_MAX,
            "title": _t(("上游模型名", "Upstream model name"), locale),
            "description": _t(("不填时用模型 ID", "Defaults to the model id"), locale),
            "x-group": "basic",
            "x-order": 10,
        },
        "timeout_seconds": {
            "type": "integer",
            "minimum": timeout_low,
            "maximum": timeout_high,
            "title": _t(("超时（秒）", "Timeout (seconds)"), locale),
            "x-group": "advanced",
            "x-order": 10,
        },
        "max_concurrency": {
            "type": "integer",
            "minimum": slots_low,
            "maximum": slots_high,
            "default": 3,
            "title": _t(("同时识别数", "Concurrent recognitions"), locale),
            "x-group": "advanced",
            "x-order": 20,
        },
        "notes": {
            "type": "string",
            "maxLength": VOICE_NOTES_MAX,
            "title": _t(("备注", "Notes"), locale),
            "x-group": "advanced",
            "x-order": 30,
        },
    }
    # ``capabilities`` is a list (outside the flat subset, §11.2): file only; left
    # out, the model serves every route of its type.
    return {
        "type": "object",
        "x-groups": _groups(locale, ("basic", _GROUP_BASIC), ("advanced", _GROUP_ADVANCED)),
        "required": [],
        "properties": properties,
        "x-file-only": ["capabilities", "default_params", "constraints", "features"],
    }


def voice_type_item(spec: VoiceTypeSpec, locale: str) -> dict[str, Any]:
    return {
        "type": spec.type,
        "label": spec.label_zh if locale == LOCALE_ZH_CN else spec.label,
        "description": _t(_DESC_VOICE, locale),
        "protocol": spec.protocol,
        "endpoints": [_VOICE_ENDPOINT_ASR],
        "modalities": [MODALITY_VOICE],
        "default_base_url": None,
        "default_auth_style": spec.default_auth_style,
        "provider_schema": voice_provider_schema(spec, locale),
        "model_schema": voice_model_schema(spec, locale),
        "key_schema": key_schema(locale),
        "schema_version": CONFIG_FORM_SCHEMA_VERSION,
    }


# ----- image / video types (§11.4) -----

_DESC_MEDIA: Text = (
    "生图 / 视频服务。模型从随包目录里选，尺寸、参数和能力都取自目录。"
    "连接测试不发真实请求。Key 只会发往你确认过的地址。",
    "Image / video service. Models are picked from the bundled catalogue, which decides "
    "sizes, parameters and capabilities. Connection tests send no real request. "
    "Keys are only sent to addresses you approved.",
)
_MEDIA_BASE_URL_DEFAULT_DESC: Text = ("可以不填，默认用 {url}", "May stay empty; defaults to {url}")
_MEDIA_BASE_URL_ROOT_DESC: Text = (
    "资源根地址，不带路径和参数，例如 https://example.openai.azure.com",
    "Resource root without path or query, e.g. https://example.openai.azure.com",
)
_MEDIA_BASE_URL_ROOT_PATTERN = r"^https?://[^/?#]+/?$"


def media_provider_schema(spec: MediaTypeSpec, locale: str) -> dict[str, Any]:
    properties: dict[str, Any] = {}
    required: list[str] = []
    if spec.base_url_editable:
        default_url = spec.default_base_url
        if spec.base_url_root_only:
            description = _t(_MEDIA_BASE_URL_ROOT_DESC, locale)
        elif default_url:
            description = _t(_MEDIA_BASE_URL_DEFAULT_DESC, locale).format(url=default_url)
        else:
            description = ""
        base_url: dict[str, Any] = {
            "type": "string",
            "format": "uri",
            # Same rule as the core's save check (one trailing "/" tolerated).
            "pattern": _MEDIA_BASE_URL_ROOT_PATTERN if spec.base_url_root_only else "^https?://",
            "maxLength": 500,
            "title": _t(("服务地址", "Base URL"), locale),
            "description": description,
            "x-placeholder": default_url or "https://example.openai.azure.com",
            "x-group": "basic",
            "x-order": 10,
        }
        if default_url:
            base_url["default"] = default_url
        else:
            required.append("base_url")
        properties["base_url"] = base_url
    if len(spec.auth_styles) > 1:
        properties["auth_style"] = {
            "type": "string",
            "enum": list(spec.auth_styles),
            "default": spec.default_auth_style,
            "x-enum-labels": {item: _t(_AUTH_LABELS[item], locale) for item in spec.auth_styles},
            "title": _t(("鉴权方式", "Authentication"), locale),
            "x-group": "advanced",
            "x-order": 10,
        }
    for item in spec.provider_fields:
        prop: dict[str, Any] = {
            "type": "string",
            "pattern": item.pattern,
            "maxLength": item.max_length,
            "title": _t(item.title, locale),
            "x-group": item.group,
            "x-order": item.order,
        }
        if item.default is not None:
            prop["default"] = item.default
        if item.description is not None:
            prop["description"] = _t(item.description, locale)
        properties[item.key] = prop
        if item.required:
            required.append(item.key)
    return {
        "type": "object",
        "x-groups": _groups(locale, ("basic", _GROUP_BASIC), ("advanced", _GROUP_ADVANCED)),
        "required": required,
        "properties": properties,
    }


def media_model_schema(spec: MediaTypeSpec, locale: str) -> dict[str, Any]:
    timeout_low, timeout_high = MEDIA_TIMEOUT_RANGE
    slots_low, slots_high = MEDIA_CONCURRENCY_RANGE
    names = [row.catalog_model for row in catalog_models(spec.type)]
    properties: dict[str, Any] = {
        "catalog_model": {
            "type": "string",
            "enum": names,
            "title": _t(("目录模型", "Catalogue model"), locale),
            "description": _t(
                (
                    "尺寸、默认参数和能力都取自这个目录条目",
                    "Sizes, default parameters and capabilities come from this catalogue row",
                ),
                locale,
            ),
            "x-group": "basic",
            "x-order": 10,
        },
        "provider_model": {
            "type": "string",
            "minLength": 1,
            "maxLength": MEDIA_PROVIDER_MODEL_MAX,
            "title": _t(("上游模型名", "Upstream model name"), locale),
            "description": _t(
                (
                    "不填就用目录里的上游名；接入点 ID、部署名之类填这里",
                    "Defaults to the catalogue's name; endpoint ids or deployment names go here",
                ),
                locale,
            ),
            "x-group": "basic",
            "x-order": 20,
        },
        "timeout_seconds": {
            "type": "integer",
            "minimum": timeout_low,
            "maximum": timeout_high,
            "default": MEDIA_DEFAULT_TIMEOUT_SECONDS,
            "title": _t(("超时（秒）", "Timeout (seconds)"), locale),
            "x-group": "advanced",
            "x-order": 10,
        },
        "max_concurrency": {
            "type": "integer",
            "minimum": slots_low,
            "maximum": slots_high,
            "default": MEDIA_DEFAULT_CONCURRENCY,
            "title": _t(("同时执行数", "Concurrent tasks"), locale),
            "x-group": "advanced",
            "x-order": 20,
        },
        "notes": {
            "type": "string",
            "maxLength": MEDIA_NOTES_MAX,
            "title": _t(("备注", "Notes"), locale),
            "x-group": "advanced",
            "x-order": 30,
        },
    }
    return {
        "type": "object",
        "x-groups": _groups(locale, ("basic", _GROUP_BASIC), ("advanced", _GROUP_ADVANCED)),
        "required": ["catalog_model"],
        "properties": properties,
    }


def media_type_item(spec: MediaTypeSpec, locale: str) -> dict[str, Any]:
    return {
        "type": spec.type,
        "label": spec.label_zh if locale == LOCALE_ZH_CN else spec.label,
        "description": _t(_DESC_MEDIA, locale),
        "protocol": spec.provider.value,
        "endpoints": list(spec.endpoints),
        "modalities": [spec.modality],
        "default_base_url": declared_base_url(spec),
        "default_auth_style": spec.default_auth_style,
        "provider_schema": media_provider_schema(spec, locale),
        "model_schema": media_model_schema(spec, locale),
        "key_schema": key_schema(locale),
        "catalog_models": [row.to_dict() for row in catalog_models(spec.type)],
        "schema_version": CONFIG_FORM_SCHEMA_VERSION,
    }


def provider_type_entry(provider_type: str, locale: str) -> dict[str, Any] | None:
    """One item of ``GET /v1/config/provider-types``; ``None`` for an unknown type."""
    for spec in active_specs():
        if spec.runtime == provider_type:
            return provider_type_item(spec, locale)
    voice = voice_type_spec(provider_type)
    if voice is not None:
        return voice_type_item(voice, locale)
    media = media_type_spec(provider_type)
    return media_type_item(media, locale) if media is not None else None


def provider_types(locale: str) -> list[dict[str, Any]]:
    """LLM runtimes, voice types, then image / video types (the loader's type sources)."""
    items = [provider_type_item(spec, locale) for spec in active_specs()]
    items.extend(voice_type_item(spec, locale) for spec in VOICE_TYPE_CATALOG)
    items.extend(media_type_item(spec, locale) for spec in MEDIA_TYPE_CATALOG)
    return items


# ----- pricing-schema -----

_PRICE_TEXTS: dict[str, tuple[Text, Text | None]] = {
    "price_per_million_input_tokens": (("输入（每百万 token）", "Input (per 1M tokens)"), None),
    "price_per_million_output_tokens": (("输出（每百万 token）", "Output (per 1M tokens)"), None),
    "price_per_million_thoughts_tokens": (
        ("思考（每百万 token）", "Thinking (per 1M tokens)"),
        ("不填按输出价算", "Defaults to the output price"),
    ),
    "price_per_million_cache_creation_input_tokens": (
        ("缓存写入（每百万 token）", "Cache write (per 1M tokens)"),
        ("不填按输入价算", "Defaults to the input price"),
    ),
    "price_per_million_cache_creation_1h_input_tokens": (
        ("1 小时缓存写入（每百万 token）", "1-hour cache write (per 1M tokens)"),
        ("不填按缓存写入价算", "Defaults to the cache write price"),
    ),
    "price_per_million_cache_read_input_tokens": (
        ("缓存读取（每百万 token）", "Cache read (per 1M tokens)"),
        ("不填按输入价算", "Defaults to the input price"),
    ),
    "price_per_million_image_input_tokens": (
        ("图片输入（每百万 token）", "Image input (per 1M tokens)"),
        None,
    ),
    "price_per_million_text_output_tokens": (
        ("文本输出（每百万 token）", "Text output (per 1M tokens)"),
        None,
    ),
    "price_per_image": (("每张", "Per image"), None),
    "fallback_price_per_image": (
        ("每张（兜底）", "Per image (fallback)"),
        ("尺寸没有单独定价时使用", "Used when the size has no own price"),
    ),
    "price_per_second": (("每秒", "Per second"), None),
    "price_per_request": (("每次", "Per request"), None),
}
_PRICE_FIELD_ORDER: tuple[str, ...] = tuple(_PRICE_TEXTS)
_MODE_TITLES: dict[str, Text] = {
    "per_token": ("按 token", "Per token"),
    "per_image": ("按张", "Per image"),
    "per_second": ("按秒", "Per second"),
    "per_request": ("按次", "Per request"),
}


def _pricing_mode_schema(mode: str, locale: str) -> dict[str, Any]:
    fields = PRICING_MODE_FIELDS[mode]
    properties: dict[str, Any] = {
        "pricing_mode": {
            "type": "string",
            "enum": [mode],
            "default": mode,
            "readOnly": True,
            "title": _t(("计价方式", "Pricing mode"), locale),
            "x-group": "basic",
            "x-order": 10,
        },
        "currency": {
            "type": "string",
            "pattern": _CURRENCY_PATTERN,
            "default": DEFAULT_DISPLAY_CURRENCY,
            "title": _t(("币种", "Currency"), locale),
            "description": _t(
                ("ISO 4217 三位代码，如 CNY、USD", "ISO 4217 code such as CNY, USD"), locale
            ),
            "x-group": "basic",
            "x-order": 20,
        },
        "note": {
            "type": "string",
            "maxLength": NOTE_MAX,
            "x-multiline": True,
            "title": _t(("来源说明", "Source note"), locale),
            "description": _t(
                ("建议写官方价目页地址和日期", "Official price page and date, for later checks"),
                locale,
            ),
            "x-group": "basic",
            "x-order": 30,
        },
    }
    order = 10
    for name in _PRICE_FIELD_ORDER:
        if name not in fields:
            continue
        title, hint = _PRICE_TEXTS[name]
        item: dict[str, Any] = {
            "type": "string",
            "pattern": _DECIMAL_PATTERN,
            "title": _t(title, locale),
            "x-placeholder": "0",
            "x-group": "prices",
            "x-order": order,
        }
        if hint is not None:
            item["description"] = _t(hint, locale)
        properties[name] = item
        order += 10
    return {
        "type": "object",
        "x-groups": _groups(locale, ("basic", _GROUP_BASIC), ("prices", _GROUP_PRICES)),
        "required": ["pricing_mode", "currency"],
        "properties": properties,
        "x-file-only": sorted(fields & _PRICING_FILE_ONLY),
    }


class UnknownModalityError(ValueError):
    pass


def pricing_schema(modality: str, locale: str) -> dict[str, Any]:
    """Per-mode flat schemas for one modality; amounts are decimal strings."""
    if modality not in MODALITIES:
        raise UnknownModalityError(modality)
    allowed = MODALITY_PRICING_MODES[modality]
    modes = [mode for mode in _PRICING_MODE_ORDER if mode in allowed]
    return {
        "modality": modality,
        "schema_version": CONFIG_FORM_SCHEMA_VERSION,
        "default_mode": modes[0],
        "amount_format": {"type": "decimal_string", "max_decimals": PRICE_MAX_DECIMALS},
        "modes": [
            {
                "pricing_mode": mode,
                "title": _t(_MODE_TITLES[mode], locale),
                "schema": _pricing_mode_schema(mode, locale),
            }
            for mode in modes
        ],
    }


__all__ = [
    "PROTOCOL_ANTHROPIC_MESSAGES",
    "PROTOCOL_OPENAI_CHAT",
    "PROTOCOL_OPENAI_RESPONSES",
    "UnknownModalityError",
    "key_schema",
    "llm_model_schema",
    "pricing_schema",
    "provider_type_entry",
    "protocol_of",
    "voice_model_schema",
    "voice_provider_schema",
    "voice_type_item",
    "provider_schema",
    "provider_type_item",
    "provider_types",
    "resolve_locale",
]
