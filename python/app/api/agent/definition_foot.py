"""带 body 的一轮的 foot 取值（自 `definition_message` 拆出，文本与键不变）。

点名技能、点名能力、@同事、确认的方案、丢图提示、子代理对话同步与问题回传引用；调用方继续从
`app.api.agent.definition_message` 导入。
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

from app.agent.orchestrator import plan_to_execution_context
from app.agent.prompts.definition_keys import (
    FOOT_MENTIONED_COLLEAGUES,
    FOOT_NOTICE,
    FOOT_PLAN,
    FOOT_QUESTION_ANSWERS,
    FOOT_REQUESTED_CAPABILITIES,
    FOOT_REQUESTED_PACK,
    FOOT_REQUESTED_SKILLS,
    FOOT_SUBAGENT_USER_DIALOG,
)
from app.agent.prompts.question_answers import question_answers_value
from app.agent.subagent_runtime import user_dialog

from .contracts import MessageRequest
from .mentioned_colleagues import mentioned_colleagues_value
from .requested_capabilities import requested_capabilities_value
from .requested_pack import requested_pack_value


def requested_skills_value(skill_names: Sequence[str]) -> str:
    if not skill_names:
        return ""
    encoded = json.dumps(list(skill_names), ensure_ascii=False, separators=(",", ":"))
    return (
        f"The user explicitly selected these installed Skills: {encoded}. "
        'Call skill(action="load", skill_name="<name>", action_name=...) directly to read the applicable Skill. '
        "Do not guess or restate Skill content into the system prompt."
    )


def plan_value(plan: dict[str, Any] | None) -> str:
    return plan_to_execution_context(plan) if plan else ""


async def user_turn_foot(
    req: MessageRequest,
    explicit_skills: Sequence[str],
    confirmed_plan: dict[str, Any] | None,
    dropped_images_notice: str,
) -> dict[str, str]:
    """带 body 的一轮的 foot：点名技能 / 能力、@同事、确认的方案、丢图提示、子代理对话同步与问题回传引用。

    会取走本对话待同步的子代理对话提示（`user_dialog.drain`），每轮只调用一次。点名能力要问宿主索引，故为异步。
    """
    return {
        FOOT_REQUESTED_SKILLS: requested_skills_value(explicit_skills),
        FOOT_REQUESTED_CAPABILITIES: await requested_capabilities_value(req),
        FOOT_REQUESTED_PACK: requested_pack_value(req),
        FOOT_MENTIONED_COLLEAGUES: mentioned_colleagues_value(req),
        FOOT_PLAN: plan_value(confirmed_plan),
        FOOT_NOTICE: dropped_images_notice,
        FOOT_SUBAGENT_USER_DIALOG: user_dialog.drain(req.thread_id),
        FOOT_QUESTION_ANSWERS: question_answers_value(req.question_answers),
    }
