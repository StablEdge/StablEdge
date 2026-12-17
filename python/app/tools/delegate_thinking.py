"""子代理的思考开关与档位：按父轮次的设置推出子代理这一轮该用哪组参数。

优先级（高到低）：
1. 父轮次明确关闭思考 → 子代理也关闭（带不带记忆都一样）。
2. 带记忆：原样沿用父轮次的开关与档位，不套槽位档位、不查清单。主请求复用父请求冻结时
   已 bind 好的模型与参数（``agent_node_fork.prepare_forked_request``），子 state 里这两个值
   只影响压缩的独立摘要请求，必须和主请求同一组，否则两边参数对不上。
3. 不带记忆：设置页槽位档位（用户为这个槽专门设的）。
4. 父轮次的档位：子模型就是父模型时直接沿用；换了模型时只有清单里该模型提供这个档位才用。
   清单取不到时无法确认，不传档位。
5. 都没有 → 不传档位，由模型默认决定。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.agent.model_slots import SLOT_AGENT
from app.agent.slot_effort import ENABLE_THINKING_KEY, REASONING_EFFORT_KEY, slot_effort
from app.llm.model_catalog import enabled_models

logger = logging.getLogger(__name__)

__all__ = ["SubagentThinking", "parent_thinking", "subagent_thinking"]


@dataclass(frozen=True, slots=True)
class SubagentThinking:
    """写进子代理初始 state 的 ``enable_thinking`` / ``reasoning_effort``。"""

    enable_thinking: bool = True
    reasoning_effort: str | None = None


def parent_thinking(meta: Mapping[str, Any]) -> SubagentThinking:
    """父轮次的设置（tool 节点从父 state 复制进 metadata）；只有明确 ``False`` 才算关闭。"""
    effort = meta.get(REASONING_EFFORT_KEY)
    return SubagentThinking(meta.get(ENABLE_THINKING_KEY, True) is not False, str(effort) if effort else None)


async def _effort_for_model(effort: str, sub_model: str, parent_model: str) -> str | None:
    """父档位对 ``sub_model`` 是否可用：同一个模型直接沿用，否则按清单里该模型的档位菜单判断。"""
    if sub_model == parent_model:
        return effort
    catalog = await enabled_models()
    if not catalog:
        logger.debug("subagent effort %s dropped: model catalog unavailable, cannot check %s", effort, sub_model)
        return None
    model = next((item for item in catalog if item.key == sub_model), None)
    if model is None or not any(effort_id == effort for effort_id, _ in model.efforts):
        logger.info("subagent effort %s dropped: not offered by model %s", effort, sub_model)
        return None
    return effort


async def subagent_thinking(
    meta: Mapping[str, Any], sub_model: str, effort_slots: tuple[str, ...], *, forked: bool
) -> SubagentThinking:
    """按模块头注的优先级算子代理这一轮的思考设置；任何一步取不到都降级为不传档位，不抛错。"""
    parent = parent_thinking(meta)
    if forked:
        return parent
    if not parent.enable_thinking:
        return SubagentThinking(enable_thinking=False)
    if effort := slot_effort(sub_model, effort_slots):
        return SubagentThinking(reasoning_effort=effort)
    if not parent.reasoning_effort:
        return SubagentThinking()
    model_config = meta.get("model_config") or {}
    parent_model = str(model_config.get(SLOT_AGENT) or "") if isinstance(model_config, Mapping) else ""
    return SubagentThinking(reasoning_effort=await _effort_for_model(parent.reasoning_effort, sub_model, parent_model))
