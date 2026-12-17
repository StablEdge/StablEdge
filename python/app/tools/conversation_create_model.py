"""`conversation(action="create")` 的新对话模型：解析、确认卡字段、卡上改动。

模型可由 Agent 用 ``CREATE_MODEL_ARG`` 指定（模型 key 或显示名），也可由用户在确认卡上改；
都没有时沿用发起对话这一轮的主模型。范围只限当前账号可用的模型（DAB 清单，与前端模型
选择器同源）：

- key 精确 → 显示名精确 → 显示名忽略大小写；同一级命中多个算重名；
- 找不到 / 重名返回 ``PEER_MODEL_NOT_FOUND`` / ``PEER_MODEL_AMBIGUOUS``，附 ``candidates`` [{id, name}]；
- 清单取不到时（离线 / 后端抖动）只接受长得像 key 的值，原样放行并标 ``unverified``——最终仍由
  后端裁决；显示名无从匹配，按找不到处理并提示改填 key。

确认卡前解析一次（失败不弹卡），工具执行时对最终采用的值（卡上改动优先）再解析一次：
卡上的改动来自前端，必须重新校验，校验不过按拒绝处理，绝不退回 Agent 原来的参数。
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.agent.model_slots import SLOT_AGENT
from app.agent.services.tool_permissions import permission_manager
from app.llm.model_catalog import CatalogModel, enabled_models
from app.tools.conversation_constants import (
    APPROVAL_MODEL_KEY,
    APPROVAL_MODEL_NAME,
    APPROVAL_MODEL_UNVERIFIED,
    CREATE_MODEL_ARG,
    MODEL_KEY_PATTERN,
    PEER_MODEL_AMBIGUOUS,
    PEER_MODEL_NOT_FOUND,
)
from app.tools.conversation_create_effort import card_effort_edit

logger = logging.getLogger(__name__)

#: 回给模型的候选上限；账号可用模型通常远少于此。
MODEL_CANDIDATES_LIMIT = 50
CATALOG_UNAVAILABLE_MESSAGE = (
    "the model catalog is unavailable right now, so model names cannot be matched; pass an exact model key"
)

__all__ = [
    "ModelChoice",
    "create_card_edits",
    "create_model_card",
    "create_model_edit",
    "inherited_model",
    "requested_model",
    "resolve_model",
]


@dataclass(frozen=True, slots=True)
class ModelChoice:
    """解析结果：真实 model_key、显示名，以及是否因清单不可用而未校验。"""

    key: str
    name: str
    unverified: bool = False


def requested_model(args: Mapping[str, Any]) -> str:
    """Agent 传入的模型；未传或空白返回空串（沿用发起对话的模型）。"""
    return str(args.get(CREATE_MODEL_ARG) or "").strip()


def inherited_model(metadata: Mapping[str, Any]) -> str:
    """发起对话这一轮的主模型 key；取不到为空串。"""
    model_config = metadata.get("model_config")
    value = model_config.get(SLOT_AGENT) if isinstance(model_config, Mapping) else None
    return value.strip() if isinstance(value, str) else ""


def _error(code: str, message: str, models: list[CatalogModel]) -> str:
    candidates = [{"id": model.key, "name": model.name} for model in models[:MODEL_CANDIDATES_LIMIT]]
    return json.dumps(
        {"ok": False, "error": {"code": code, "message": message, "candidates": candidates}},
        ensure_ascii=False,
    )


def _pick(requested: str, hits: list[CatalogModel]) -> tuple[ModelChoice | None, str]:
    if len(hits) == 1:
        return ModelChoice(key=hits[0].key, name=hits[0].name), ""
    return None, _error(
        PEER_MODEL_AMBIGUOUS, f"model {requested!r} matches several models; pass the model key (id)", hits
    )


async def resolve_model(requested: str) -> tuple[ModelChoice | None, str]:
    """返回 ``(解析结果, 错误回执)``；错误回执非空时解析结果为 ``None``。"""
    catalog = await enabled_models()
    if not catalog:
        if re.fullmatch(MODEL_KEY_PATTERN, requested):
            return ModelChoice(key=requested, name=requested, unverified=True), ""
        return None, _error(PEER_MODEL_NOT_FOUND, CATALOG_UNAVAILABLE_MESSAGE, [])
    for model in catalog:
        if model.key == requested:
            return ModelChoice(key=model.key, name=model.name), ""
    exact = [model for model in catalog if model.name == requested]
    if exact:
        return _pick(requested, exact)
    folded = requested.casefold()
    loose = [model for model in catalog if model.name.casefold() == folded]
    if loose:
        return _pick(requested, loose)
    return None, _error(
        PEER_MODEL_NOT_FOUND, f"model {requested!r} is not available to this account; choose one of candidates", catalog
    )


async def create_model_card(card: Any, metadata: Mapping[str, Any]) -> tuple[Any, str]:
    """把新对话的模型摆进确认卡参数；返回 ``(卡片参数, 阻断回执)``。

    没指定模型时只写沿用的 key（显示名由前端按自己的模型清单渲染），不额外请求清单。
    """
    if not isinstance(card, Mapping):
        return card, ""
    requested = requested_model(card)
    if not requested:
        inherited = inherited_model(metadata)
        if not inherited:
            return card, ""
        return {**card, APPROVAL_MODEL_KEY: inherited, APPROVAL_MODEL_NAME: inherited}, ""
    choice, blocked = await resolve_model(requested)
    if choice is None:
        return card, blocked
    return {
        **card,
        APPROVAL_MODEL_KEY: choice.key,
        APPROVAL_MODEL_NAME: choice.name,
        APPROVAL_MODEL_UNVERIFIED: choice.unverified,
    }, ""


def create_card_edits(approval_id: str, card: Any) -> tuple[dict[str, str] | None, str | None]:
    """取走卡上的改动（只取一次）：``(模型改动, 卡上选的思考强度)``，没改的一项为 ``None``。"""
    edits = permission_manager.take_edits(approval_id)
    return _model_edit(approval_id, card, edits), card_effort_edit(approval_id, edits)


def create_model_edit(approval_id: str, card: Any) -> dict[str, str] | None:
    """用户在卡上改了模型时返回 ``{"from": 原 key, "to": 新值}``，否则 ``None``。"""
    return create_card_edits(approval_id, card)[0]


def _model_edit(approval_id: str, card: Any, edits: Mapping[str, str]) -> dict[str, str] | None:
    chosen = edits.get(CREATE_MODEL_ARG, "")
    shown = str(card.get(APPROVAL_MODEL_KEY) or "") if isinstance(card, Mapping) else ""
    if not chosen or chosen == shown:
        return None
    logger.info("conversation create %s: model changed on card %s -> %s", approval_id, shown or "-", chosen)
    return {"from": shown, "to": chosen}
