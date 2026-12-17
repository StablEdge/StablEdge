"""准入研判用哪个模型：本人在设置里选了就用选的，否则跟随后台模型（Agent 槽起的兜底链）。

选中的模型可能已被删除或当前账号不再可用：这时回落到后台模型并记一条带码的 warn，
不让研判因此失败（研判失败会让外部任务卡在待接入里）。
"""

from __future__ import annotations

import logging

from app.llm.background_model import resolve_background_model_key

logger = logging.getLogger(__name__)

#: 选中的研判模型解析不到、已回落到后台模型（只记日志，不回给宿主）。
WARN_CODE_MODEL_UNAVAILABLE = "INTAKE_JUDGE_MODEL_UNAVAILABLE"


async def resolve_judge_model_key(requested: str | None) -> str:
    """研判模型 key。

    用途：`/issue-intake/judge` 选模型。
    参数：`requested` 宿主带来的本人所选模型；`None` / 空白表示跟随 Agent。
    返回：所选模型在当前账号可用清单里时原样返回；否则返回后台模型（可能为空串，由调用方报无模型）。
    边界：只有带了所选模型时才查可用清单（经 DAB，失败回落空列表 = 视为不可用并回落）。
    """
    wanted = (requested or "").strip()
    if wanted:
        from app.llm import model_catalog

        if any(model.key == wanted for model in await model_catalog.enabled_models()):
            return wanted
        logger.warning("intake judge model unavailable, falling back [%s]", WARN_CODE_MODEL_UNAVAILABLE)
    return await resolve_background_model_key()
