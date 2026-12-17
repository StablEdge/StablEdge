"""本地核心模型目录 `GET /v1/llm/public-models` → DAB `/models` 形状（对齐稿 v0.2 §2.1，B 类 D2 / D7）。

翻成 DAB 形状后，sidecar 的 `app.llm.model_catalog` 与前端 `modelCatalogParse.ts` 都不用分叉：
前端在 Me 下经 sidecar `/api/v1/settings/model-keys` 的 `models` 拿到同一份。

- `pricing`、`provider_model_name` 在 public-models **顶层**，DAB 放在 `capabilities` 里；
- `context_window_tokens` 为 null 时不输出（和桌面对齐：缺省 = 不知道，不再拿默认值冒充）。使用方都已处理缺省：
  用量环取其他模型的最小窗口或默认值、模型下拉不显示、system 里的当前模型段省掉窗口；`icon` 取 model_id；
- `auto_naming` 不从核心取（由桌面设置决定，D11），这里不输出；
- 只收 LLM：带 `modality` 且不是 llm 的条目丢掉（public-models 本来只列 LLM，防核心以后放宽）；
- 思考能力（P-010）只认核心的 Me 字段 `thinking_caps`（原始值，null = 不知道），不读核心
  `capabilities.has_thinking` 等：那里没配的也是 False，分不出「不支持」和「不知道」。
  输出到和 DAB 同名同位置的扁平字段 `capabilities.has_thinking / supports_thinking_disabled /
  default_thinking`（MH 对齐稿 §2.1、A5），只放已知的键，不知道就不出；核心的 `thinking_forced=true`
  折成 `has_thinking=true` + `supports_thinking_disabled=false`，不输出 thinking_forced。
- `capabilities.source{provider_id, provider_name, host}`（P-015）照抄核心下发的值，host 只有主机名。
- `capabilities.brand{id, name}`、`prompt_cache_ttls`、`prompt_cache_ttl_default`（P-013）照抄，null 不出。
"""

from __future__ import annotations

from typing import Any, Final

ITEMS_FIELD: Final = "items"
MODELS_FIELD: Final = "models"
#: 能对话的模态；`model_catalog` 判断「声明不能对话」（P-034）也用它。
MODALITY_LLM: Final = "llm"
MODALITY_FIELD: Final = "modality"
#: 输出上限（词元数），放在目录项 `capabilities` 下。
MAX_OUTPUT_FIELD: Final = "max_output_tokens"
#: 能不能对话（P-034，MH 对齐 12-14）：目录项 `capabilities.chat`，缺省 = true；false 的照样列出，由桌面过滤。
#: 核心平铺在顶层或放在 `capabilities` 里都照抄，后者优先。
CHAT_FIELD: Final = "chat"
#: 能不能调工具（P-038）：目录项 `capabilities.tools`，缺省 = true；false 的模型 sidecar 按纯对话发。
TOOLS_FIELD: Final = "tools"
#: 目录项 `capabilities` 下的窗口（词元数）；sidecar 的 Me 能力档案也从这里取（`model_catalog.local_model_profile`）。
CONTEXT_WINDOW_FIELD: Final = "context_window_tokens"
#: public-models 顶层 → DAB 目录项顶层（同名照抄）。
_TOP_LEVEL_FIELDS: Final = ("display_name", "description", "thinking_effort", "thinking_efforts")
#: public-models 顶层 → DAB `capabilities.*`。
_TOP_TO_CAPABILITIES: Final = ("pricing", "provider_model_name", MAX_OUTPUT_FIELD, CHAT_FIELD)
#: public-models `capabilities.*` → DAB `capabilities.*`（同名照抄）。brand / 缓存时长是 P-013：前端的图标、
#: 品牌和缓存时长开关只看目录，不再按模型名猜；核心没给（旧 wheel）就不出。
_CAPABILITY_FIELDS: Final = (
    "is_multimodal",
    CONTEXT_WINDOW_FIELD,
    CHAT_FIELD,
    TOOLS_FIELD,
    "brand",
    "prompt_cache_ttls",
    "prompt_cache_ttl_default",
)
#: 核心 Me 字段：思考能力原始值。
THINKING_CAPS_FIELD: Final = "thinking_caps"
#: 目录项 `capabilities` 下的思考能力（和 DAB 同名的扁平字段）与来源。
HAS_THINKING_FIELD: Final = "has_thinking"
THINKING_DISABLE_FIELD: Final = "supports_thinking_disabled"
DEFAULT_THINKING_FIELD: Final = "default_thinking"
THINKING_FIELDS: Final = (HAS_THINKING_FIELD, THINKING_DISABLE_FIELD, DEFAULT_THINKING_FIELD)
_THINKING_FORCED: Final = "thinking_forced"
#: sidecar 内部的思考能力键（`model_catalog.thinking_caps_of` 产出，`slot_effort.thinking_params` 读）。
CAP_SUPPORTED: Final = "supported"
CAP_CAN_DISABLE: Final = "can_disable"
CAP_DEFAULT_ON: Final = "default_on"
SOURCE_FIELD: Final = "source"
_SOURCE_KEYS: Final = ("provider_id", "provider_name", "host")


def _thinking_caps(item: dict[str, Any]) -> dict[str, bool]:
    """核心 `thinking_caps` → 三个扁平字段，只留已知的键；强制思考折成「支持且关不掉」。"""
    source = item.get(THINKING_CAPS_FIELD)
    if not isinstance(source, dict):
        return {}
    caps = {field: source[field] for field in THINKING_FIELDS if isinstance(source.get(field), bool)}
    if source.get(_THINKING_FORCED) is True:
        caps[HAS_THINKING_FIELD] = True
        caps[THINKING_DISABLE_FIELD] = False
    return caps


def _source(item: dict[str, Any]) -> dict[str, str] | None:
    caps = item.get("capabilities")
    raw = caps.get(SOURCE_FIELD) if isinstance(caps, dict) else None
    if not isinstance(raw, dict):
        return None
    out = {key: raw[key] for key in _SOURCE_KEYS if isinstance(raw.get(key), str) and raw[key]}
    return out or None


def _model(item: dict[str, Any]) -> dict[str, Any] | None:
    model_id = str(item.get("model_id") or "").strip()
    modality = item.get(MODALITY_FIELD)
    if not model_id or (modality is not None and modality != MODALITY_LLM):
        return None
    out: dict[str, Any] = {"model_key": model_id, "icon": model_id}
    out.update({field: item[field] for field in _TOP_LEVEL_FIELDS if item.get(field) is not None})
    out.setdefault("display_name", model_id)
    source_caps = item.get("capabilities") if isinstance(item.get("capabilities"), dict) else {}
    caps: dict[str, Any] = {field: item[field] for field in _TOP_TO_CAPABILITIES if item.get(field) is not None}
    caps.update({field: source_caps[field] for field in _CAPABILITY_FIELDS if source_caps.get(field) is not None})
    caps.update(_thinking_caps(item))
    if source := _source(item):
        caps[SOURCE_FIELD] = source
    out["capabilities"] = caps
    return out


def catalog_payload(public_models: Any) -> dict[str, Any]:
    """`{items:[…]}` → `{models:[{model_key, display_name, …, capabilities:{…}}]}`；形状不对的条目丢掉。"""
    items = public_models.get(ITEMS_FIELD) if isinstance(public_models, dict) else None
    models = [model for item in items or [] if isinstance(item, dict) and (model := _model(item))]
    return {MODELS_FIELD: models}
