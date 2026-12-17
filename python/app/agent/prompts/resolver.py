"""Single resolver for editable system-prompt slots.

**用户设置是追加而非替换**。基底(企业模板或内置默认)始终完整保留,用户写的内容以
`<user_preferences>` 段落附在其后。两条不可让的理由:

1. 内置 role 正文承载的是工具纪律(专用工具优先级、连续失败 2 次必须换策略、需要动手
   时直接调工具而不是只给建议)。允许替换的话,用户写一句"你是我的写作助手"就把这些
   静默清空了,而他几乎不可能把"Agent 不干活了"这个现象归因到自己改过提示词;
2. 替换会让该用户从此屏蔽掉所有后续企业模板更新,把登录期 hash 同步通道(契约 §13)
   整条架空。追加语义下企业更新永远流得下来。

代价是用户无法**删除**内置规则,只能追加相抵的指令。`<user_preferences>` 的引言句因此
显式写明冲突时以上层规则为准,把裁决权交出去而不是让模型自己猜。
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, replace
from enum import StrEnum
from typing import TYPE_CHECKING

from app.agent.services.mode_policy import (
    PIPELINE_AGENT,
    PIPELINE_CHAT,
    PIPELINE_COMPLEX,
    PIPELINE_SUBAGENT,
    PIPELINE_SUBAGENT_OPERATOR,
)
from app.config import config

if TYPE_CHECKING:
    from app.llm.engine import LLMEngine

EDITABLE_PIPELINES = frozenset(
    {
        PIPELINE_CHAT,
        PIPELINE_AGENT,
        PIPELINE_COMPLEX,
        PIPELINE_SUBAGENT,
        PIPELINE_SUBAGENT_OPERATOR,
    }
)
EDITABLE_SLOTS = frozenset({"role"})

#: 用户追加段落的引言:声明它的生效边界,避免与上层规则冲突时行为不可预测。
USER_PREFERENCES_INTRO = (
    "Below are preferences added by the user. Follow them as long as they do not violate the safety boundaries "
    "and rules above. When they conflict, the rules above win."
)


def format_user_preferences(text: str) -> str:
    """把用户追加内容包成带边界声明的独立段落。"""
    return f"\n\n<user_preferences>\n{USER_PREFERENCES_INTRO}\n\n{text}\n</user_preferences>"


class PromptSource(StrEnum):
    """基底层来源。用户追加不是一个"来源",它叠加在基底之上。"""

    ENTERPRISE = "enterprise"
    BUILTIN = "builtin"


@dataclass(frozen=True, slots=True)
class ResolvedPromptSlot:
    pipeline: str
    slot: str
    #: 基底 + 用户追加段落的最终正文。
    content: str
    source: PromptSource
    revision: str
    #: 用户追加的原文;空串表示没有追加。
    user_addition: str = ""

    @property
    def base_content(self) -> str:
        """不含用户追加段落的基底正文。"""
        if not self.user_addition:
            return self.content
        return self.content.removesuffix(format_user_preferences(self.user_addition))


class PromptResolver:
    """Resolve one slot as (unexpired enterprise | built-in) + optional user addition."""

    def __init__(self, engine: LLMEngine | None = None):
        self._engine = engine

    async def resolve(self, pipeline: str, slot: str, built_in: str) -> ResolvedPromptSlot:
        base = await self.resolve_inherited(pipeline, slot, built_in)
        addition = _user_addition(pipeline, slot)
        if addition is None:
            return base

        text = str(addition["content"]).strip()
        return replace(
            base,
            content=f"{base.content}{format_user_preferences(text)}",
            revision=f"{base.revision}+user:{addition['updated_at']}",
            user_addition=text,
        )

    async def resolve_inherited(self, pipeline: str, slot: str, built_in: str) -> ResolvedPromptSlot:
        """只解析基底:企业模板 > built-in,不带用户追加。

        设置页用它显示"你的补充会附加在哪一层之后"。企业模板到位后这句说明自然从
        "系统默认"变成"企业模板",前端不需要判断层级。
        """
        _check_editable(pipeline, slot)

        if self._engine is not None:
            template_getter = getattr(self._engine, "get_enterprise_prompt_template", None)
            template = await template_getter(pipeline, slot) if callable(template_getter) else None
            # 退役：最早 0.5.0，DAB 全量提供 pipeline/slot 模板后删除（见 engine.get_agent_system_prompt）。
            if template is None and pipeline == "agent":
                legacy_getter = getattr(self._engine, "get_agent_system_prompt", None)
                if callable(legacy_getter):
                    legacy_content = await legacy_getter("desktop")
                    if legacy_content:
                        template = {"content": legacy_content, "revision": "legacy"}
            if template is not None and str(template.get("content", "")).strip():
                return ResolvedPromptSlot(
                    pipeline=pipeline,
                    slot=slot,
                    content=str(template["content"]),
                    source=PromptSource.ENTERPRISE,
                    revision=str(template.get("revision") or template.get("etag") or "enterprise"),
                )

        return ResolvedPromptSlot(
            pipeline=pipeline,
            slot=slot,
            content=built_in,
            source=PromptSource.BUILTIN,
            revision=f"sha256:{hashlib.sha256(built_in.encode('utf-8')).hexdigest()[:16]}",
        )


def _check_editable(pipeline: str, slot: str) -> None:
    if pipeline not in EDITABLE_PIPELINES:
        raise ValueError(f"unsupported prompt pipeline: {pipeline}")
    if slot not in EDITABLE_SLOTS:
        raise ValueError(f"prompt slot is not editable: {slot}")


def user_preferences_block(pipeline: str) -> str:
    """某条管线 role 槽的用户追加段落（不带前导空行）；没有追加时为空串。"""
    addition = _user_addition(pipeline, "role")
    if addition is None:
        return ""
    return format_user_preferences(str(addition["content"]).strip()).lstrip("\n")


def _user_addition(pipeline: str, slot: str) -> dict[str, object] | None:
    for item in config.prompt_overrides:
        if (
            item.get("pipeline") == pipeline
            and item.get("slot") == slot
            and item.get("enabled") is True
            and str(item.get("content", "")).strip()
        ):
            return item
    return None
