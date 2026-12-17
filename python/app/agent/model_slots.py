"""Agent 模型槽位（model role slot）的单一真源。

槽位名同时是三处的键，必须逐字一致，所以集中在这里声明，禁止在节点 / 工具里
散写字面量：

1. sidecar `PUT /api/v1/settings/models` 的 wire 字段名（`settings_routes` 的
   `ModelConfigUpdate` / `ModelAssignments`）；
2. `state["model_config"]` 的字典键（图内各节点读它选模型）；
3. 前端 `modelStore.AGENT_SLOTS`（设置页按它渲染角色行）。

**回落语义不统一，别用一个 helper 套所有槽**：`planner` / `critic` / `subagent`
未设置时继承 `agent`（它们是「同一个 agent 的不同职责」，用主模型跑得通）；
`vision` 未设置时回落后端的 vision 路由别名而**不是** `agent`——agent 模型不一定
支持视觉，回落它会把原本能看图的调用打成瞎子。
"""

from __future__ import annotations

from typing import Any

from app.llm.model_key import require_concrete_model_key

# 主 ReAct 循环（`nodes/agent_node.py`），也是下面三个槽的回落目标。
#
# 请求装配（`api/agent/message_builder._build_model_config`）始终用请求中的真实
# model_key 覆盖本槽；它也是其它角色槽未设置时的继承目标。
SLOT_AGENT = "agent"

# 方案生成：Plan 模式（`api/agent/message_routes`）与 Complex 档的 harness_start
# （`nodes/harness.py`），两者都经 `orchestrator.generate_plan`。
SLOT_PLANNER = "planner"

# 结果复核与收尾：Complex 档的 harness_review（`nodes/critic.py`）与 harness_end
# 总结（`nodes/harness.py`）。
SLOT_CRITIC = "critic"

# 子代理子图（`tools/delegate.py`）。子代理干只读调研，通常可以用比主模型更便宜
# 的档位，所以值得独立成槽。`SubAgentSpec.model` 显式指定时优先级更高。
SLOT_SUBAGENT = "subagent"

# 子代理模型档位（方案 §2.6，5d）：上面的 `subagent` 就是「标准」档；另加快速与深度两档。
# 快速档未设置时回落标准档（再回落 agent），深度档未设置时直接用 agent（不让「深度」比主模型弱）。
# 只由 `tools/delegate_overrides.py` 读；Team 成员仍只读 `subagent`。
SLOT_SUBAGENT_FAST = "subagent_fast"
SLOT_SUBAGENT_DEEP = "subagent_deep"

# 图片分析工具（`tools/image_analysis.py` 的 analyze_image / analyze_images 与
# pdf_tool 的 vision 模式）。**不覆盖**「对话里直接发图」——那条路径用的是 agent
# 模型本身的多模态能力，见 `message_builder._resolve_image_support`。
SLOT_VISION = "vision"

MODEL_ROLE_SLOTS: tuple[str, ...] = (
    SLOT_AGENT,
    SLOT_PLANNER,
    SLOT_CRITIC,
    SLOT_SUBAGENT_FAST,
    SLOT_SUBAGENT,
    SLOT_SUBAGENT_DEEP,
    SLOT_VISION,
)

# vision 槽未设置时发给后端的 model_key：这是 desktop-agent backend 侧的**路由
# 别名**（后端把它解析到当前配置的视觉模型），与本模块的 `SLOT_VISION` 恰好同名
# 但语义不同——一个是设置页槽位名，一个是 wire 上的 model_key 取值。
VISION_ROUTED_MODEL_KEY = "vision"


def slot_model(
    model_config: dict[str, str] | None,
    slot: str,
    *,
    fallback: str | None = None,
) -> str:
    """取槽位的真实模型 key；未设置时使用显式 fallback，否则拒绝。"""
    value = (model_config or {}).get(slot)
    return require_concrete_model_key(value if value else fallback)


def with_purpose_effort(llm: Any, model_id: str) -> Any:
    """给规划 / 复核调用绑上对应槽位的思考强度（实现见 `app.agent.slot_effort`）。"""
    from app.agent.slot_effort import bind_effort, purpose_slot_effort

    return bind_effort(llm, purpose_slot_effort(model_id))


def slot_model_or_agent(model_config: dict[str, str] | None, slot: str) -> str:
    """取 `slot` 槽，未设置时继承必须已配置为真实 key 的 `agent` 槽。

    供 `planner` / `critic` / `subagent` 使用；`vision` **不要**用本函数（回落目标
    不同，见模块头注）。
    """
    configured = (model_config or {}).get(slot)
    if configured:
        return require_concrete_model_key(configured)
    return slot_model(model_config, SLOT_AGENT)
