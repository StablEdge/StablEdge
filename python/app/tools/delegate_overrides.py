"""subagent_tool 的单项覆盖（方案 §5.1）与模型档位（§2.6，5d）。

预设给出默认的交付方式、插话、主子对话、用户对话与模型档位；主 Agent 在 ``run`` 时可以单独覆盖其中几项。
覆盖违反 §3.1 的组合约束时直接返回错误码，不静默修正。档位决定用哪个模型槽：

- ``fast`` → ``subagent_fast``，未设置时按 ``standard`` 继续回落；
- ``standard`` → ``subagent``（沿用旧键），未设置时用主模型；
- ``deep`` → ``subagent_deep``，未设置时直接用主模型（不让「深度」比主模型弱）。

带记忆（``inherit_context=true``）的 run 一律用主模型；``SubAgentSpec.model`` 钉死的模型优先于档位。
"""

from __future__ import annotations

import dataclasses
from dataclasses import dataclass
from typing import Any

from app.agent.model_slots import (
    SLOT_AGENT,
    SLOT_SUBAGENT,
    SLOT_SUBAGENT_DEEP,
    SLOT_SUBAGENT_FAST,
)
from app.agent.subagent_runtime.constants import (
    DELIVER_DOCUMENT,
    ERR_DELIVER_INHERIT_CONTEXT,
    ERR_INSTANCE_UNAVAILABLE,
    ERR_INTERACTIVE_UNATTENDED,
    ERR_OVERRIDE_RUN_ONLY,
    ERR_TIER_INHERIT_CONTEXT,
    TIER_DEEP,
    TIER_FAST,
    TIER_STANDARD,
    TIERS,
    WRITE_REPORT_TOOL_NAME,
)
from app.agent.subagents import SubAgentRegistry, SubAgentSpec
from app.llm.model_key import require_concrete_model_key
from app.primitives.tools import BaseTool
from app.tools.delegate_admin import subagent_error
from app.tools.delegate_constants import SUBAGENT_CAPABILITY_OPERABLE

#: 每个档位依次尝试的槽位；都没设时用主模型（``agent`` 槽）。
_TIER_SLOTS: dict[str, tuple[str, ...]] = {
    TIER_FAST: (SLOT_SUBAGENT_FAST, SLOT_SUBAGENT),
    TIER_STANDARD: (SLOT_SUBAGENT,),
    TIER_DEEP: (SLOT_SUBAGENT_DEEP,),
}
#: 可写预设被降到快速档时附在工具结果里的提醒（方案 §8「档位配置不当」）。
FAST_WRITER_NOTE = '提醒：这个可写子代理按 tier="fast" 跑，快速档模型可能改不稳，交付后请仔细核对改动。'


@dataclass(frozen=True)
class RunOverrides:
    """``run`` 的单项覆盖；空串 / ``None`` 表示沿用预设。"""

    deliver: str = ""
    steerable: bool | None = None
    interactive: bool | None = None
    dialog: bool | None = None
    tier: str = ""

    def given(self) -> list[str]:
        """主 Agent 实际传了的覆盖项名字。"""
        return [f.name for f in dataclasses.fields(self) if getattr(self, f.name) not in ("", None)]


def reject_outside_run(overrides: RunOverrides, action: str) -> str | None:
    """覆盖项只对 ``run`` 有意义；别的动作带了就报错，不悄悄丢掉。"""
    if given := overrides.given():
        return subagent_error(ERR_OVERRIDE_RUN_ONLY, f"{'、'.join(given)} 只用于 run，{action} 不接受")
    return None


def apply_overrides(
    spec: SubAgentSpec, overrides: RunOverrides, *, inherit_context: bool, unattended: bool
) -> SubAgentSpec | str:
    """把覆盖叠到预设上，返回本次 run 用的 spec；违反组合约束时返回错误 JSON。"""
    if inherit_context:
        if overrides.tier:
            return subagent_error(
                ERR_TIER_INHERIT_CONTEXT, "带记忆的子代理只能用主模型（为了复用主对话缓存），不能传 tier"
            )
        if overrides.deliver == DELIVER_DOCUMENT:
            return subagent_error(
                ERR_DELIVER_INHERIT_CONTEXT,
                '带记忆的子代理沿用主对话的工具列表，没有 write_report，不能 deliver="document"',
            )
        if overrides.dialog or overrides.interactive:
            return subagent_error(
                ERR_INSTANCE_UNAVAILABLE, "带记忆的子代理留不下可续跑的实例，不能开启 dialog / interactive"
            )
    if overrides.interactive and unattended:
        return subagent_error(
            ERR_INTERACTIVE_UNATTENDED, "无人值守时没有用户在子代理标签页里对话，不能 interactive=true"
        )
    changes = {name: getattr(overrides, name) for name in overrides.given()}
    return dataclasses.replace(spec, **changes) if changes else spec


def report_tools(tools: list[BaseTool], deliver: str) -> list[BaseTool]:
    """按交付方式补上或去掉 ``write_report``：document 必须有，inline 不该有（预设本来就一致时原样返回）。"""
    from app.agent.subagent_runtime.report_tool import ALL_WRITE_REPORT_TOOLS

    has_report = any(tool.name == WRITE_REPORT_TOOL_NAME for tool in tools)
    if deliver == DELIVER_DOCUMENT:
        return tools if has_report else [*tools, *ALL_WRITE_REPORT_TOOLS]
    return [tool for tool in tools if tool.name != WRITE_REPORT_TOOL_NAME] if has_report else tools


def tier_model(model_config: dict[str, str] | None, tier: str) -> str:
    """档位解析到的模型 key；都没设且主模型也缺时抛 ``ValueError``。"""
    config = model_config or {}
    for slot in _TIER_SLOTS.get(tier, _TIER_SLOTS[TIER_STANDARD]):
        if value := config.get(slot):
            return require_concrete_model_key(value)
    return require_concrete_model_key(config.get(SLOT_AGENT))


def tier_effort_slots(tier: str) -> tuple[str, ...]:
    """档位取思考强度时依次尝试的槽位：与 :func:`tier_model` 的回落顺序一致，最后是 ``agent``。"""
    return (*_TIER_SLOTS.get(tier, _TIER_SLOTS[TIER_STANDARD]), SLOT_AGENT)


def tier_model_or(model_config: dict[str, str] | None, tier: str, fallback: str) -> str:
    """同 :func:`tier_model`，取不到时沿用 ``fallback``（续跑时用上一轮的模型）。"""
    try:
        return tier_model(model_config, tier)
    except ValueError:
        return fallback


def spec_model(spec: SubAgentSpec, model_config: dict[str, str] | None) -> str:
    """不带记忆时子代理用的模型：``spec.model`` 钉死的优先，否则按档位。"""
    return spec.model or tier_model(model_config, spec.tier)


def effective_tier(spec: SubAgentSpec, forked: bool) -> str:
    """卡片上显示的档位：带记忆或钉死模型的 run 不按档位选模型，返回空串。"""
    return "" if forked or spec.model else spec.tier


def tier_note(spec: SubAgentSpec, overrides: RunOverrides) -> str:
    if overrides.tier == TIER_FAST and spec.capability == SUBAGENT_CAPABILITY_OPERABLE:
        return FAST_WRITER_NOTE
    return ""


def preset_catalog(registry: SubAgentRegistry, model_config: dict[str, str] | None) -> dict[str, Any]:
    """``list`` 返回的预设默认值与三档当前解析到的模型，主 Agent 据此判断要不要覆盖。"""
    tiers = {tier: tier_model_or(model_config, tier, "") for tier in TIERS}
    presets = [
        {
            "name": spec.name,
            "capability": spec.capability,
            "deliver": spec.deliver,
            "steerable": spec.steerable,
            "dialog": spec.dialog,
            "interactive": spec.interactive,
            "tier": effective_tier(spec, False),
            "model": spec.model or tiers.get(spec.tier, ""),
        }
        for spec in registry.list_all()
    ]
    return {"presets": presets, "tiers": tiers}
