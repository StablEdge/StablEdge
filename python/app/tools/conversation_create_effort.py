"""`conversation(action="create")` 的新对话思考强度：确认卡上的选择、执行前重新校验。

强度只能由用户在确认卡上选（审批 edits 的 ``CREATE_EFFORT_EDIT``），Agent 参数里没有这一项。
卡上显示的就是新对话会用的强度，所以只要所选模型有强度菜单，前端就把当前显示的档位带回来。

前端可被伪造，执行时对最终采用的模型重新校验：档位必须在该模型的 ``thinking_efforts`` 菜单里。
校验不过按拒绝处理（``PEER_EFFORT_INVALID``，附该模型的可选档位），绝不悄悄换成别的档位。
模型清单取不到时只接受长得像档位 id 的值，原样放行——最终仍由后端裁决（与模型同一口径）。
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Mapping
from typing import Any

from app.llm.model_catalog import enabled_models
from app.tools.conversation_constants import (
    CREATE_EFFORT_EDIT,
    CREATE_EFFORT_EDIT_METADATA_KEY,
    EFFORT_ID_PATTERN,
    PEER_EFFORT_INVALID,
)

logger = logging.getLogger(__name__)

__all__ = ["card_effort_edit", "chosen_effort", "final_effort"]


def card_effort_edit(approval_id: str, edits: Mapping[str, str]) -> str | None:
    """已批准的卡上选定的强度（档位 id）；卡上没带时为 ``None``。"""
    chosen = str(edits.get(CREATE_EFFORT_EDIT) or "").strip()
    if not chosen:
        return None
    logger.info("conversation create %s: reasoning effort chosen on card %s", approval_id, chosen)
    return chosen


def chosen_effort(metadata: Mapping[str, Any]) -> str:
    """确认门注入的卡上强度；没有为空串。"""
    value = metadata.get(CREATE_EFFORT_EDIT_METADATA_KEY)
    return value.strip() if isinstance(value, str) else ""


def _error(message: str, candidates: list[dict[str, str]]) -> str:
    return json.dumps(
        {"ok": False, "error": {"code": PEER_EFFORT_INVALID, "message": message, "candidates": candidates}},
        ensure_ascii=False,
    )


async def final_effort(model_key: str, effort: str) -> tuple[str, str]:
    """校验卡上选的强度属于新对话最终用的模型；返回 ``(档位 id, 错误回执)``。

    没选强度时返回 ``("", "")``：新对话不记强度，与以前一样按模型默认档 / 用户记忆走。
    """
    if not effort:
        return "", ""
    if not model_key:
        return "", _error("a reasoning effort was chosen but the new conversation has no model", [])
    catalog = await enabled_models()
    if not catalog:
        if re.fullmatch(EFFORT_ID_PATTERN, effort):
            return effort, ""
        return "", _error(f"reasoning effort {effort!r} is not a valid effort id", [])
    model = next((item for item in catalog if item.key == model_key), None)
    if model is None:
        return "", _error(f"model {model_key!r} is not available, so its reasoning effort cannot be checked", [])
    candidates = [{"id": effort_id, "name": name} for effort_id, name in model.efforts]
    if not any(effort_id == effort for effort_id, _ in model.efforts):
        return "", _error(f"reasoning effort {effort!r} is not offered by model {model_key!r}", candidates)
    return effort, ""
