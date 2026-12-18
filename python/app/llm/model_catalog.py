"""可用模型清单（DAB `GET /models` 的薄封装）。

真源在 desktopAgentBackend：哪些模型对这个账号开着、叫什么 key，只有它知道。这里只
做一件事——把那份清单取回来，供"需要校验用户/模型给的 model_key"的地方共用。

取不到时返回空集合，**调用方必须把空集当作"无法校验"而不是"没有可用模型"**：
拿不到清单时拒掉一切 key 会让换模型在离线/后端抖动时变成硬失败，而 model_key 本身
最终仍由后端裁决。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

from app.credentials import try_dab_context
from app.llm.cloud_http import cloud_client
from app.llm.core import client as core_client
from app.llm.core.catalog import (
    CAP_CAN_DISABLE,
    CAP_DEFAULT_ON,
    CAP_SUPPORTED,
    CHAT_FIELD,
    CONTEXT_WINDOW_FIELD,
    DEFAULT_THINKING_FIELD,
    HAS_THINKING_FIELD,
    MODALITY_FIELD,
    MODALITY_LLM,
    THINKING_DISABLE_FIELD,
    TOOLS_FIELD,
)
from app.llm.core.routing import catalog_request, local_catalog
from app.llm.model_successors import SUCCESSORS_FIELD, model_name_memory, parse_model_successors

logger = logging.getLogger(__name__)

#: 目录扁平字段 → :func:`thinking_caps_of` 的键（`slot_effort.thinking_params` 读后者）。
_THINKING_CAP_KEYS = (
    (HAS_THINKING_FIELD, CAP_SUPPORTED),
    (THINKING_DISABLE_FIELD, CAP_CAN_DISABLE),
    (DEFAULT_THINKING_FIELD, CAP_DEFAULT_ON),
)

#: 目录项里的思考档位列表 ``[{id, display_name, is_default?}]`` 与默认档 ``{id, display_name}``（DAB / MH 同名）。
EFFORTS_FIELD = "thinking_efforts"
DEFAULT_EFFORT_FIELD = "thinking_effort"
EFFORT_IS_DEFAULT_FIELD = "is_default"

#: 清单请求超时；这是交互路径上的一次辅助查询，不值得让用户多等。
CATALOG_TIMEOUT_SECONDS = 5.0


#: 选择器里的「自动」不是真实模型，不进清单（与前端 `loadModels` 的过滤一致）。
AUTO_MODEL_KEY = "auto"


@dataclass(frozen=True, slots=True)
class CatalogModel:
    """清单里的一项：真实 model_key、显示名（缺显示名时用 key）与思考强度菜单 ``(id, 显示名)``。

    ``chat_capable`` 只有目录明确声明不能对话时为 False（P-034，见 :func:`declares_no_chat`）。
    ``default_effort`` 是目录声明的默认档 id（没声明时为空串），和前端 ``resolveModelEffort`` 同一口径。
    """

    key: str
    name: str
    efforts: tuple[tuple[str, str], ...] = ()
    chat_capable: bool = True
    default_effort: str = ""


@dataclass(frozen=True, slots=True)
class CatalogSnapshot:
    """一次 `/models` 的可用模型（目录顺序）与后继声明 ``{from: to}``。取不到时两者都为空。"""

    models: tuple[CatalogModel, ...] = ()
    successors: dict[str, str] = field(default_factory=dict)

    @property
    def keys(self) -> set[str]:
        return {model.key for model in self.models}

    @property
    def non_chat_keys(self) -> set[str]:
        """目录声明不能对话的模型；兜底切换不挑它们（P-034）。"""
        return {model.key for model in self.models if not model.chat_capable}


async def _catalog_payload() -> dict[str, Any]:
    """DAB 清单响应顶层；任何失败都回落空 dict。"""
    dab = await try_dab_context()
    if dab is None:
        return {}
    try:
        if dab.lease.is_local_core:
            # 本地核心（sidecar 里的 MH 组件）读 public_models，翻成 DAB `/models` 形状。
            return local_catalog()
        url, headers = catalog_request(dab)
        async with cloud_client(timeout=CATALOG_TIMEOUT_SECONDS) as client:
            resp = await client.get(url, headers=headers)
            if resp.status_code != 200:
                return {}
            payload = resp.json()
    except Exception as e:
        logger.warning("fetch valid model keys failed: %s", e)
        return {}
    return payload if isinstance(payload, dict) else {}


def _items_of(payload: dict[str, Any]) -> list[dict[str, Any]]:
    items = payload.get("models", [])
    return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []


def thinking_caps_of(model_key: str) -> dict[str, bool] | None:
    """本地核心目录里该模型的思考能力 ``{supported, can_disable, default_on}``（P-010），只含已知的键。

    从 ``capabilities.has_thinking / supports_thinking_disabled / default_thinking`` 取。只读进程内的
    本地核心目录，不发请求；团队版没有本地核心、查不到或一个键都不知道时是 None，调用方照以前发参数。
    """
    if not model_key or not core_client.is_installed():
        return None
    try:
        items = _items_of(local_catalog())
    except Exception as e:
        logger.debug("local catalog unavailable for thinking caps: %s", e)
        return None
    for item in items:
        if item.get("model_key") != model_key:
            continue
        caps = item.get("capabilities")
        if not isinstance(caps, dict):
            return None
        known = {out: caps[src] for src, out in _THINKING_CAP_KEYS if isinstance(caps.get(src), bool)}
        return known or None
    return None


#: 能力档案里的窗口键（压缩判断、用量帧分母都读它，见 ``agent_node_support`` / ``harness``）。
PROFILE_CONTEXT_WINDOW = "context_window"
#: 能力档案里的工具键（和 DAB ``/model-profile`` 同名）；False = 按纯对话发（P-038）。
PROFILE_SUPPORTS_TOOLS = "supports_tools"
#: 目录和模型档案的图片输入能力字段名不同；不能用模型名或服务商猜测。
CATALOG_MULTIMODAL = "is_multimodal"
PROFILE_SUPPORTS_MULTIMODAL = "supports_multimodal"


def local_model_profile(model_key: str) -> dict[str, Any]:
    """Me 的能力档案：从本地核心目录取窗口、图片输入能力和明确不支持工具的声明。

    Me 没有 DAB ``/model-profile``，档案原来恒为空，压缩和用量环都落到默认 128K（用户把窗口改成 1M 也不生效）。
    窗口取目录里的 ``capabilities.context_window_tokens``，它跟着用户在模型详情里改的值走（核心进程内即时生效）。
    图片输入只认布尔值，缺失或无效时保持未知，由调用方尝试发送。没有本地核心或查不到时返回空 dict。
    """
    if not model_key or not core_client.is_installed():
        return {}
    try:
        items = _items_of(local_catalog())
    except Exception as e:
        logger.debug("local catalog unavailable for model profile: %s", e)
        return {}
    for item in items:
        if item.get("model_key") != model_key:
            continue
        caps = item.get("capabilities") if isinstance(item.get("capabilities"), dict) else {}
        profile: dict[str, Any] = {}
        window = caps.get(CONTEXT_WINDOW_FIELD)
        if isinstance(window, int) and not isinstance(window, bool) and window > 0:
            profile[PROFILE_CONTEXT_WINDOW] = window
        if caps.get(TOOLS_FIELD) is False:
            profile[PROFILE_SUPPORTS_TOOLS] = False
        if isinstance(vision := caps.get(CATALOG_MULTIMODAL), bool):
            profile[PROFILE_SUPPORTS_MULTIMODAL] = vision
        return profile
    return {}


async def _catalog_items() -> list[dict[str, Any]]:
    """DAB 清单原始条目；任何失败都回落空列表。"""
    return _items_of(await _catalog_payload())


async def enabled_models() -> list[CatalogModel]:
    """当前账号可用的模型（key + 显示名），范围与前端模型选择器一致；失败为空列表（= 无法校验）。"""
    models = _models_of(await _catalog_items())
    model_name_memory.remember((model.key, model.name) for model in models)
    return models


async def catalog_snapshot() -> CatalogSnapshot:
    """一次请求同时给出可用模型与后继声明，并把显示名记进进程内记忆（供下架后同名匹配）。

    老 DAB 不带 ``model_successors`` 时后继为空，行为与以前一致。
    """
    payload = await _catalog_payload()
    models = _models_of(_items_of(payload))
    model_name_memory.remember((model.key, model.name) for model in models)
    successors = parse_model_successors(payload.get(SUCCESSORS_FIELD), (model.key for model in models))
    return CatalogSnapshot(models=tuple(models), successors=successors)


def _models_of(items: list[dict[str, Any]]) -> list[CatalogModel]:
    models: list[CatalogModel] = []
    for item in items:
        key = str(item.get("model_key") or "").strip()
        if not key or key.lower() == AUTO_MODEL_KEY:
            continue
        name = str(item.get("display_name") or "").strip() or key
        efforts = _efforts(item.get(EFFORTS_FIELD))
        models.append(
            CatalogModel(
                key=key,
                name=name,
                efforts=efforts,
                chat_capable=not declares_no_chat(item),
                default_effort=_default_effort(item, efforts),
            )
        )
    return models


def declares_no_chat(item: dict[str, Any]) -> bool:
    """目录项明确声明不能对话：``capabilities.chat`` 为 False，或给了 ``modality`` 且不是 llm。

    只看能力声明、不认模型名；没声明一律算能对话（和前端 ``modelCatalogParse`` 同一口径）。
    输出上限不当暗号（维护者 12-14 定，MH 不允许 0）。
    """
    caps = item.get("capabilities") if isinstance(item.get("capabilities"), dict) else {}
    if caps.get(CHAT_FIELD) is False:
        return True
    modality = item.get(MODALITY_FIELD) or caps.get(MODALITY_FIELD)
    return isinstance(modality, str) and bool(modality.strip()) and modality.strip().lower() != MODALITY_LLM


def _efforts(raw: Any) -> tuple[tuple[str, str], ...]:
    """`thinking_efforts` [{id, display_name}] → ``((id, 显示名), ...)``；形状不对的项丢掉。"""
    if not isinstance(raw, list):
        return ()
    menu: list[tuple[str, str]] = []
    for entry in raw:
        effort_id = str(entry.get("id") or "").strip() if isinstance(entry, dict) else ""
        if effort_id:
            menu.append((effort_id, str(entry.get("display_name") or "").strip() or effort_id))
    return tuple(menu)


def _default_effort(item: dict[str, Any], efforts: tuple[tuple[str, str], ...]) -> str:
    """目录声明的默认档：顶层 ``thinking_effort.id``，其次档位列表里 ``is_default`` 的一项；不在菜单里的不算。"""
    menu = {effort_id for effort_id, _ in efforts}
    declared = item.get(DEFAULT_EFFORT_FIELD)
    effort_id = str(declared.get("id") or "").strip() if isinstance(declared, dict) else ""
    if effort_id in menu:
        return effort_id
    raw = item.get(EFFORTS_FIELD)
    for entry in raw if isinstance(raw, list) else []:
        if isinstance(entry, dict) and entry.get(EFFORT_IS_DEFAULT_FIELD) is True:
            candidate = str(entry.get("id") or "").strip()
            if candidate in menu:
                return candidate
    return ""


def _keys_of(items: list[dict[str, Any]]) -> set[str]:
    return {m["model_key"] for m in items if m.get("model_key")}


async def enabled_model_keys() -> set[str]:
    """当前账号可用的 model_key 集合；任何失败都回落空集合（= 无法校验）。"""
    return _keys_of(await _catalog_items())


async def enabled_catalog() -> tuple[set[str], list[dict[str, Any]]]:
    """一次请求同时给出 model_key 集合与 DAB 原始目录项（`/model-keys` 用）。

    原始项原样给出、不做任何按供应商的处理：宿主（终端版的 `models.list`）自己挑要的字段。
    任何失败都是 ``(空集合, 空列表)``。
    """
    items = await _catalog_items()
    return _keys_of(items), items
