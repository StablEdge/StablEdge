"""设置页角色槽位的思考强度：按实际用上的槽位取档位，绑到这次模型调用上。

档位按槽位记（`config.ModelAssignments.efforts`），不按模型记：两个槽选同一个模型时
各用各的档位。没设档位的槽不注入任何思考参数，由后端用模型默认档。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from app.agent.context.harness_llm import ROLE_PLAN, ROLE_PLANNER, ROLE_REVIEW, ROLE_SUMMARY
from app.agent.model_slots import (
    SLOT_AGENT,
    SLOT_CRITIC,
    SLOT_PLANNER,
    SLOT_SUBAGENT,
    SLOT_VISION,
)
from app.llm.core.catalog import CAP_CAN_DISABLE, CAP_DEFAULT_ON, CAP_SUPPORTED
from app.llm.proxy.constants import PARAM_REASONING_EFFORT, PARAM_THINKING, THINKING_DISABLED, THINKING_ENABLED
from app.llm.proxy.context import current_request_purpose

#: 各角色按回落顺序依次尝试的槽位（与 `model_slots.slot_model_or_agent` 的回落一致）。
PLANNER_SLOTS: tuple[str, ...] = (SLOT_PLANNER, SLOT_AGENT)
CRITIC_SLOTS: tuple[str, ...] = (SLOT_CRITIC, SLOT_AGENT)
#: Team 成员只读 subagent 槽；委托子代理按档位的槽位链见 `tools.delegate_overrides.tier_effort_slots`。
SUBAGENT_SLOTS: tuple[str, ...] = (SLOT_SUBAGENT, SLOT_AGENT)
#: vision 槽不回落 agent（见 `model_slots` 头注），档位也只认它自己。
VISION_SLOTS: tuple[str, ...] = (SLOT_VISION,)
#: 会话 state（及 tool 节点复制出的 metadata）里思考开关与档位的键。
ENABLE_THINKING_KEY = "enable_thinking"
REASONING_EFFORT_KEY = "reasoning_effort"
#: 档位强弱顺序（低 → 高），与前端 ``modelCatalog.ts`` 的 ``EFFORT_RANK`` 一致；不在表里的 id（如「默认」）不参与比较。
THINKING_EFFORT_ORDER: tuple[str, ...] = ("low", "medium", "high", "max")

_PURPOSE_SLOTS: dict[str, tuple[str, ...]] = {
    ROLE_PLAN: PLANNER_SLOTS,
    ROLE_PLANNER: PLANNER_SLOTS,
    ROLE_REVIEW: CRITIC_SLOTS,
    # 收尾总结用 critic 槽的模型（`harness_end`），档位也跟它走；登记在这里，缓存快照才与实际发送同源。
    ROLE_SUMMARY: CRITIC_SLOTS,
}


def slot_effort(model_id: str, slots: tuple[str, ...]) -> str | None:
    """`slots` 里第一个指派的模型正是 `model_id` 的槽位的档位。

    只认指派与实际模型一致的槽：对话里 agent 槽会被对话区选的模型覆盖，这时设置页
    agent 槽的档位不能套到别的模型上；回落到 agent 槽时，档位跟着 agent 槽走。
    """
    from app.config import model_assignments

    assigned = model_assignments.get_snapshot()
    efforts = model_assignments.efforts()
    for slot in slots:
        if assigned.get(slot) == model_id:
            return efforts.get(slot)
    return None


def role_slot_effort(role: str, model_id: str) -> str | None:
    """规划 / 复核 / 收尾总结角色对应槽位的档位；角色不在表里时返回 ``None``。"""
    slots = _PURPOSE_SLOTS.get(role)
    return slot_effort(model_id, slots) if slots and model_id else None


def role_effort_params(role: str, model_id: str) -> dict[str, str]:
    """:func:`role_slot_effort` 对应的请求参数，供缓存快照计入 request_options。"""
    return effort_params(role_slot_effort(role, model_id))


def purpose_slot_effort(model_id: str) -> str | None:
    """按当前请求用途（规划 / 复核）取对应槽位的档位；用途未知时不注入。"""
    return role_slot_effort(current_request_purpose.get() or "", model_id)


def effort_params(effort: str | None) -> dict[str, str]:
    """有档位时的请求参数 `thinking=enabled` + `reasoning_effort`（与 agent 节点同一组），没有就是空表。"""
    return {PARAM_THINKING: THINKING_ENABLED, PARAM_REASONING_EFFORT: effort} if effort else {}


def thinking_params(
    enable_thinking: bool, reasoning_effort: str | None, *, caps: Mapping[str, bool] | None = None
) -> dict[str, str]:
    """对话区思考开关与档位对应的请求参数：关闭时 ``thinking=disabled``，开启且选了档位时同 :func:`effort_params`，
    否则是空表（模型默认）。主对话请求与压缩的独立摘要请求共用，两边档位一致。

    ``caps``：模型的思考能力（``model_catalog.thinking_caps_of``，只含已知的键；P-010），只在值明确时改变参数：

    - ``supported`` 为 False：什么都不发（档位也不发），按钮此时是藏起来的，state 里的旧档位不算数；
    - ``can_disable`` 为 False：不发 ``thinking=disabled``，用户之前关过也当开（按钮锁在开）；
    - ``default_on`` 为 False：开启且没选档位也明确发 ``thinking=enabled``，不然「开」等于模型默认的「关」。

    None 或缺键（不知道，含团队版）照旧。
    """
    caps = caps or {}
    if caps.get(CAP_SUPPORTED) is False:
        return {}
    if not enable_thinking and caps.get(CAP_CAN_DISABLE) is not False:
        return {PARAM_THINKING: THINKING_DISABLED}
    if not reasoning_effort and caps.get(CAP_DEFAULT_ON) is False:
        return {PARAM_THINKING: THINKING_ENABLED}
    return effort_params(reasoning_effort)


def state_thinking_params(state: Mapping[str, Any], *, caps: Mapping[str, bool] | None = None) -> dict[str, str]:
    """按会话 state 的 ``enable_thinking`` / ``reasoning_effort`` 取 :func:`thinking_params`；只有明确 ``False`` 才算关闭。

    ``caps`` 里的 ``default_on`` 只在用户明确开启（``enable_thinking`` 为 ``True``）时生效；字段缺省（不表态）
    仍交给模型默认。``supported`` / ``can_disable`` 总是生效。
    """
    effort = state.get(REASONING_EFFORT_KEY)
    if caps and state.get(ENABLE_THINKING_KEY) is not True:
        caps = {key: value for key, value in caps.items() if key != CAP_DEFAULT_ON}
    return thinking_params(
        state.get(ENABLE_THINKING_KEY, True) is not False,
        str(effort) if effort else None,
        caps=caps,
    )


def state_thinking_metadata(state: Mapping[str, Any]) -> dict[str, Any]:
    """tool 节点复制进 metadata 的本轮思考设置：委托子代理据此继承父轮次（``tools.delegate_thinking``）。"""
    return {
        ENABLE_THINKING_KEY: state.get(ENABLE_THINKING_KEY, True) is not False,
        REASONING_EFFORT_KEY: state.get(REASONING_EFFORT_KEY),
    }


def lower_effort(menu: Sequence[str], current: str | None) -> str | None:
    """菜单 *menu* 里比 *current* 低的档中最高的一档（按 :data:`THINKING_EFFORT_ORDER`）；当前档不可比或已是最低时为 None。"""
    if not current or current not in THINKING_EFFORT_ORDER:
        return None
    rank = THINKING_EFFORT_ORDER.index(current)
    lower = [effort for effort in menu if effort in THINKING_EFFORT_ORDER[:rank]]
    return max(lower, key=THINKING_EFFORT_ORDER.index) if lower else None


def bind_effort(llm: Any, effort: str | None) -> Any:
    """有档位时把 :func:`effort_params` 绑到模型上；没有就原样返回。"""
    params = effort_params(effort)
    return llm.bind(**params) if params else llm
