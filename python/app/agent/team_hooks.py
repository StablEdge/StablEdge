"""StablEdge Me 开源导出树里的 :mod:`app.agent.team_hooks`（导出时按 ``export/me-strip.list`` [replace] 换上）。

个人版没有同事与转发：这里的名字与团队版一一对应（单测核对 ``__all__`` 与函数签名），全部是空实现——
不读同事内容、不透传触发来源、不挂转发工具。请求体里若带了同事字段，按宽松模型收下后丢弃，不让整条消息 422。
本文件不得引用任何被剥路径。
"""

from __future__ import annotations

from collections.abc import Mapping
from contextvars import Token
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict

#: 协议名照旧保留（工具能力表、提示词按名字比较）；Me 里不会出现这个工具。
SHARE_TOOL_NAME = "share_with_colleague"
TRIGGER_REF_FIELD = "trigger_ref"

__all__ = [
    "SHARE_TOOL_NAME",
    "TRIGGER_REF_FIELD",
    "ColleagueAgentRequest",
    "ColleagueReq",
    "ShareReferenceItem",
    "ShareRefs",
    "TriggerRefItem",
    "TurnTrigger",
    "colleague_tool_block",
    "format_share_context",
    "prepend_share_context",
    "reset_turn_trigger",
    "resolve_turn_trigger",
    "set_turn_trigger",
    "share_card_kinds",
    "share_card_summary",
    "share_head_ctx",
    "share_head_values",
    "share_tools",
    "trigger_ref_extra",
]


class _Ignored(BaseModel):
    """收下任意字段、不校验也不使用。"""

    model_config = ConfigDict(extra="ignore")


class ShareReferenceItem(_Ignored):
    pass


class ColleagueAgentRequest(_Ignored):
    pass


class TriggerRefItem(_Ignored):
    pass


ShareRefs = list[ShareReferenceItem] | None
ColleagueReq = ColleagueAgentRequest | None
_NoTokens = tuple[Token[Any] | None, Token[Any] | None]


@dataclass(frozen=True)
class TurnTrigger:
    ref: dict[str, str] | None = None
    colleague_source: bool = False


def colleague_tool_block(tool_name: str, args: Mapping[str, Any], metadata: Mapping[str, Any]) -> str | None:
    return None


def share_head_ctx(req: Any) -> dict[str, Any]:
    return {}


def share_head_values(ctx: Mapping[str, Any]) -> tuple[ShareRefs, ColleagueReq]:
    return None, None


def format_share_context(share_refs: ShareRefs, colleague: ColleagueReq = None) -> str:
    return ""


def prepend_share_context(content: str, share_refs: ShareRefs, colleague: ColleagueReq = None) -> str:
    return content


def resolve_turn_trigger(item: TriggerRefItem | None, colleague_request: ColleagueReq = None) -> TurnTrigger:
    return TurnTrigger()


def set_turn_trigger(trigger: TurnTrigger | None) -> _NoTokens:
    return None, None


def reset_turn_trigger(tokens: _NoTokens) -> None:
    return None


def trigger_ref_extra() -> dict[str, str] | None:
    return None


def share_tools() -> list[Any]:
    return []


def share_card_kinds() -> dict[str, tuple[str, dict[str, str]]]:
    return {}


def share_card_summary(question: Mapping[str, Any]) -> str:
    return ""
