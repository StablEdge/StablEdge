"""Host → Sidecar 批量启用状态（`PUT /api/v1/skills/enabled-state`）。

宿主 user.db 的 `skill_registry.enabled` 是 Skill 启停的唯一真相源。Sidecar 只在内存里
保留一份停用名单（`SkillRegistry._host_disabled`），`register` 时同步套用，所以 reload
重扫磁盘不会把已停用的 Skill 放回 Agent 目录；进程重启后名单为空，由宿主在就绪前整批重推。

名单里允许出现当前未加载的名字（例如插件尚未挂载的 Skill）：它们照样记入名单，之后
被加载时直接是停用态；响应里通过 `unknown` 告诉调用方，不算错误。
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from app.skills.constants import SKILL_ENABLED_STATE_MODE_PATCH, SKILL_ENABLED_STATE_MODE_REPLACE
from app.skills.registry import SkillRegistry

SkillEnabledStateMode = Literal["replace", "patch"]


class SkillEnabledStateRequest(BaseModel):
    """请求体。字段与语义一经发布不再改（Skill 合集整组启停复用）。"""

    mode: SkillEnabledStateMode = SKILL_ENABLED_STATE_MODE_REPLACE
    disabled: list[str] = Field(default_factory=list)
    # 仅 patch 模式使用：从停用名单里移除这些名字。
    enabled: list[str] = Field(default_factory=list)


class SkillEnabledStateResult(BaseModel):
    mode: SkillEnabledStateMode
    # 应用后的完整停用名单（排序）。
    disabled: list[str]
    # 请求里出现、但当前注册表没有加载的名字（排序）。
    unknown: list[str]


def apply_enabled_state(registry: SkillRegistry, req: SkillEnabledStateRequest) -> SkillEnabledStateResult:
    disabled = {name.strip() for name in req.disabled if name.strip()}
    enabled = {name.strip() for name in req.enabled if name.strip()}
    if req.mode == SKILL_ENABLED_STATE_MODE_PATCH:
        target = (registry.host_disabled_names() - enabled) | disabled
        requested = disabled | enabled
    else:
        target = disabled
        requested = disabled
    registry.set_host_disabled(target)
    unknown = sorted(name for name in requested if registry.get(name) is None)
    return SkillEnabledStateResult(mode=req.mode, disabled=sorted(target), unknown=unknown)
