"""插件来源轮次（Q459 `agent.lite.*` / `agent.trigger`）的请求字段与 Lite 约束。

宿主按插件会话复核后填 `plugin_origin` 再转给 sidecar（契约 §6）。带它的一轮只能是一次普通的
Agent Lite 发送：不编排、非任务、非专注、非团队、不无人值守、不续跑、不是系统生成的轮次、
不带「用户已确认的方案」，其余组合在请求校验阶段拒绝（422），不进图。没带它的请求不受影响。

`PluginOriginRequestFields` 是 `MessageRequest` 的基类层（叠在「/」能力引用字段之上）。校验器读的
模式字段声明在 `MessageRequest` 上，按字段名直接取、不给默认值：字段改名时校验报错，不会悄悄放行。
字段名与取值和宿主 / 前端的同名契约一致，改动时三端同步。
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.agent.services.mode_policy import MODE_AGENT

from .capability_contracts import CapabilityRequestFields

PLUGIN_ORIGIN_FIELD = "plugin_origin"

SURFACE_KIND_WORKSPACE = "workspace"
SURFACE_KIND_PAGE = "page"
SURFACE_KIND_WINDOW = "window"
#: 插件发起这一轮的界面：侧栏面板 / 整页 / 独立窗口或悬浮窗（契约 §2）。
PluginSurfaceKind = Literal["workspace", "page", "window"]

#: `MessageRequest` 上必须等于 `MODE_AGENT` 的字段。
CHAT_MODE_FIELD = "chat_mode"

#: 422 信息里只带拒绝原因，不带请求内容。
REJECT_CHAT_MODE = "chat_mode_not_agent"
REJECT_HARNESS = "harness_requested"
REJECT_TASK_BUILDER = "task_builder_requested"
REJECT_FOCUS = "focus_present"
REJECT_UNATTENDED = "unattended_requested"
REJECT_TEAM = "team_present"
REJECT_RESUME = "resume_requested"
REJECT_HARNESS_RESUME = "harness_resume_requested"
REJECT_COMPACT_ONLY = "compact_only_requested"
REJECT_SYSTEM_ORIGIN = "system_origin_present"
#: `plan_context` 会被当成用户已确认的方案并跳过入口闸，插件不能替用户确认。
REJECT_PLAN_CONTEXT = "plan_context_present"
PLUGIN_ORIGIN_REJECT_TEMPLATE = "plugin_origin turn must be a plain Agent Lite send: {reason}"

#: 插件来源轮次必须保持「未设置」的字段：(字段名, 未设置值, 拒绝原因)。
#: 布尔字段的未设置值是 False，可选对象 / 字面量字段是 None；一律按 `is` 比对而不是真值，
#: 空对象、空串都算「设置了」。
LITE_TURN_UNSET_FIELDS: tuple[tuple[str, bool | None, str], ...] = (
    ("harness", False, REJECT_HARNESS),
    ("task_builder", False, REJECT_TASK_BUILDER),
    ("focus", None, REJECT_FOCUS),
    ("unattended", False, REJECT_UNATTENDED),
    ("team", None, REJECT_TEAM),
    ("resume", False, REJECT_RESUME),
    ("harness_resume", False, REJECT_HARNESS_RESUME),
    ("compact_only", False, REJECT_COMPACT_ONLY),
    ("system_origin", None, REJECT_SYSTEM_ORIGIN),
    ("plan_context", None, REJECT_PLAN_CONTEXT),
)


class PluginOrigin(BaseModel):
    """宿主按插件会话复核过的来源；`plugin_id`、`surface_kind` 以宿主会话为准（契约 §6）。"""

    model_config = ConfigDict(extra="forbid")

    plugin_id: str = Field(min_length=1)
    instance_id: str = Field(min_length=1)
    run_id: str = Field(min_length=1)
    surface_kind: PluginSurfaceKind


def lite_turn_violation(request: BaseModel) -> str | None:
    """插件来源轮次违反的第一条约束的拒绝原因；是一次普通的 Agent Lite 发送时返回 None。"""
    if getattr(request, CHAT_MODE_FIELD) != MODE_AGENT:
        return REJECT_CHAT_MODE
    for field_name, unset_value, reason in LITE_TURN_UNSET_FIELDS:
        if getattr(request, field_name) is not unset_value:
            return reason
    return None


class PluginOriginRequestFields(CapabilityRequestFields):
    """`MessageRequest` 的基类层：插件来源字段与它的 Lite 约束。None = 不是插件发起的轮次。"""

    plugin_origin: PluginOrigin | None = None

    @model_validator(mode="after")
    def validate_plugin_origin_turn(self) -> PluginOriginRequestFields:
        if self.plugin_origin is None:
            return self
        reason = lite_turn_violation(self)
        if reason is not None:
            raise ValueError(PLUGIN_ORIGIN_REJECT_TEMPLATE.format(reason=reason))
        return self
