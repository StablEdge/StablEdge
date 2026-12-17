"""通用设置（``/api/v1/settings/general``）的数值上下限与卡片类别清单。

GET 原样带给宿主：宿主写入前先按 ``limits`` 查一遍范围（越界时能报出 min / max，终端
``/settings runtime`` 据此提示），终端安全页按 ``card_timeout_categories`` 列可选类别。
PUT 的校验也用同一组常量，两边不会漂移。
"""

from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, Field

from app.tools.delegate_constants import (
    SUBAGENT_CONCURRENCY_MIN,
    SUBAGENT_MAX_PARALLEL_CALLS,
    SUBAGENT_SHADOW_RULE_MAX_CHARS,
    SUBAGENT_SHADOW_RULES_MAX,
)

#: 单轮迭代熔断上限；0 = 不限。与前端 ``generalSettings.ts`` 的 ``MAX_ITERATIONS_MIN`` / ``MAX`` 一致。
MAX_ITERATIONS_MIN = 0
MAX_ITERATIONS_MAX = 999
#: 确认卡片的等待秒数（与前端 ``APPROVAL_TIMEOUT_SECONDS_MIN`` / ``MAX`` 一致）。
APPROVAL_TIMEOUT_SECONDS_MIN = 60
APPROVAL_TIMEOUT_SECONDS_MAX = 360

#: ``limits`` 里每个整数字段的键名（宿主 ``settings_core::general::fields::LIMIT_MIN`` / ``LIMIT_MAX``）。
LIMIT_MIN = "min"
LIMIT_MAX = "max"
#: 列表字段的上限键名：条数、单条字符数。宿主的范围检查只认 min / max，这两个键它会跳过。
LIMIT_MAX_ITEMS = "max_items"
LIMIT_MAX_CHARS = "max_chars"


def general_limits() -> dict[str, dict[str, int]]:
    """各字段的闭区间上下限（整数字段）与列表上限（排除规则）。"""
    return {
        "max_iterations": {LIMIT_MIN: MAX_ITERATIONS_MIN, LIMIT_MAX: MAX_ITERATIONS_MAX},
        "approval_timeout_seconds": {
            LIMIT_MIN: APPROVAL_TIMEOUT_SECONDS_MIN,
            LIMIT_MAX: APPROVAL_TIMEOUT_SECONDS_MAX,
        },
        "subagent_max_concurrency": {
            LIMIT_MIN: SUBAGENT_CONCURRENCY_MIN,
            LIMIT_MAX: SUBAGENT_MAX_PARALLEL_CALLS,
        },
        "subagent_shadow_excludes": {
            LIMIT_MAX_ITEMS: SUBAGENT_SHADOW_RULES_MAX,
            LIMIT_MAX_CHARS: SUBAGENT_SHADOW_RULE_MAX_CHARS,
        },
    }


def card_timeout_categories() -> list[str]:
    """可设为「一直等」的卡片类别，按设置页展示顺序。"""
    # 延迟导入：与 ``update_general`` 同口径，路由模块加载时不拉起 agent 服务层。
    from app.agent.services.card_timeouts import CARD_TIMEOUT_CATEGORIES

    return list(CARD_TIMEOUT_CATEGORIES)


#: PUT 各整数字段的类型：上下限与 GET 的 ``limits`` 同源（迭代上限 0 = 不限）。
MaxIterations = Annotated[int, Field(ge=MAX_ITERATIONS_MIN, le=MAX_ITERATIONS_MAX)]
ApprovalTimeoutSeconds = Annotated[int, Field(ge=APPROVAL_TIMEOUT_SECONDS_MIN, le=APPROVAL_TIMEOUT_SECONDS_MAX)]
SubagentMaxConcurrency = Annotated[int, Field(ge=SUBAGENT_CONCURRENCY_MIN, le=SUBAGENT_MAX_PARALLEL_CALLS)]


class GeneralLimitsFields(BaseModel):
    """通用设置快照（``GeneralSnapshot``）里随 GET 带给宿主的两项，构造时自动填好。"""

    #: 各字段上下限（见 :func:`general_limits`）；宿主写入前据此查范围。
    limits: dict[str, dict[str, int]] = Field(default_factory=general_limits)
    #: 可设为「一直等」的卡片类别（按展示顺序）。
    card_timeout_categories: list[str] = Field(default_factory=card_timeout_categories)
