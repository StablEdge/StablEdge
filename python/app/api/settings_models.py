"""设置页角色模型指派的 wire 形态与写入校验（`/api/v1/settings/models`）。

槽位名与消费端语义见 `app.agent.model_slots`（槽位单一真源）。Pydantic 需要静态字段，
无法从 `MODEL_ROLE_SLOTS` 生成，两者的一致性由
`test_settings_routes.py::test_wire_shape_matches_model_role_slots` 锁住。

思考强度按槽位记在并列的 `efforts` 表里（槽位 → 档位 id），不是按模型记：两个槽选同一个
模型也能各用各的档位。消费见 `app.agent.slot_effort`。
"""

from __future__ import annotations

from dataclasses import dataclass, field

from pydantic import BaseModel, Field

from app.agent.model_slots import MODEL_ROLE_SLOTS
from app.api._envelope import ApiError, err
from app.llm.model_key import require_concrete_model_key

#: 槽位 → 档位表在 wire 上的字段名（与槽位名并列，不会与之冲突）。
EFFORTS_FIELD = "efforts"
#: 授权目录取不到或为空：无法校验，整笔拒绝（可重试）。
MODEL_POLICY_UNAVAILABLE = "MODEL_POLICY_UNAVAILABLE"
MODEL_POLICY_UNAVAILABLE_MESSAGE = "model authorization catalog is unavailable or empty"
#: 要写入的模型不在当前账号的目录里（已下架或未开通）：整笔拒绝，重试无用。
MODEL_NOT_FOUND = "MODEL_NOT_FOUND"
#: 档位 id 的长度上限：挡住任意长串写进内存表、再被宿主落盘。
MAX_EFFORT_ID_CHARS = 64


class ModelConfigUpdate(BaseModel):
    """Model assignment update.

    槽位字段：省略 = 不修改，显式 `null` = 清槽（清槽时该槽的档位一并清掉）。
    `efforts`：省略 = 不修改；表内某槽为 `null` 或空串 = 清掉该槽档位（回到模型默认档）。
    """

    agent: str | None = None
    planner: str | None = None
    critic: str | None = None
    subagent: str | None = None
    vision: str | None = None
    subagent_fast: str | None = None
    subagent_deep: str | None = None
    efforts: dict[str, str | None] | None = None


class ModelAssignments(BaseModel):
    """`model_assignments` 快照的 wire shape。

    所有槽位都是可选 `str`；`None` 表示该槽位未设置，非空值必须是真实模型 key。
    `efforts` 只含已配置模型的槽位。新增角色时在 `app.agent.model_slots` 登记后，
    这里与 `ModelConfigUpdate` 都要显式补字段（一致性由单测锁住）。
    """

    agent: str | None = None
    planner: str | None = None
    critic: str | None = None
    subagent: str | None = None
    vision: str | None = None
    subagent_fast: str | None = None
    subagent_deep: str | None = None
    efforts: dict[str, str] = Field(default_factory=dict)


@dataclass(frozen=True)
class ModelUpdatePlan:
    """校验通过、尚未写入的一次更新。"""

    updates: dict[str, str] = field(default_factory=dict)
    removals: list[str] = field(default_factory=list)
    #: 槽位 → 档位；`None` 表示清掉。只有请求带了 `efforts` 时才非空。
    efforts: dict[str, str | None] = field(default_factory=dict)


def plan_model_update(req: ModelConfigUpdate) -> ModelUpdatePlan:
    """校验整份补丁；有任何一项不合法就抛 `ValueError`，不做部分写入。"""
    updates: dict[str, str] = {}
    removals: list[str] = []
    for key in MODEL_ROLE_SLOTS:
        if key not in req.model_fields_set:
            continue
        value = getattr(req, key)
        if value is None:
            removals.append(key)
        else:
            updates[key] = require_concrete_model_key(value)
    efforts: dict[str, str | None] = {}
    if EFFORTS_FIELD in req.model_fields_set and req.efforts is not None:
        for slot, raw in req.efforts.items():
            if slot not in MODEL_ROLE_SLOTS:
                raise ValueError(f"Unknown model slot '{slot}' in efforts")
            effort = (raw or "").strip()
            if len(effort) > MAX_EFFORT_ID_CHARS:
                raise ValueError(f"Thinking effort id for '{slot}' is too long")
            efforts[slot] = effort or None
    return ModelUpdatePlan(updates=updates, removals=removals, efforts=efforts)


def validate_catalog_membership(updates: dict[str, str], valid_keys: set[str]) -> ApiError | None:
    """要写入的模型必须都在授权目录里；不合格返回拒绝信封，合格返回 `None`。

    目录为空即无法校验（`MODEL_POLICY_UNAVAILABLE`，可重试），fail-closed 不放行。有一个 key 不在
    目录里就整笔拒绝并带 `MODEL_NOT_FOUND`：前端据此显示「模型已下线」而不是通用失败。
    """
    if not valid_keys:
        return err(MODEL_POLICY_UNAVAILABLE_MESSAGE, code=MODEL_POLICY_UNAVAILABLE, retryable=True)
    for concrete_key in updates.values():
        if concrete_key not in valid_keys:
            return err(f"Model '{concrete_key}' not found or disabled", code=MODEL_NOT_FOUND)
    return None


def apply_model_update(plan: ModelUpdatePlan) -> None:
    """把已校验的补丁写进共享快照：先清槽、再设模型、最后设档位。"""
    from app.config import model_assignments

    for key in plan.removals:
        model_assignments.remove(key)
    for key, concrete_key in plan.updates.items():
        model_assignments.set(key, concrete_key)
    for slot, effort in plan.efforts.items():
        # 同一请求里被清掉的槽不再记档位，免得以后重新指派时冒出旧档位。
        if slot not in plan.removals:
            model_assignments.set_effort(slot, effort)


def assignments_snapshot() -> ModelAssignments:
    """当前指派（含各槽档位）的 wire 快照。"""
    from app.config import model_assignments

    return ModelAssignments(**model_assignments.to_dict(), efforts=model_assignments.efforts())
