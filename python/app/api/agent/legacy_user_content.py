"""不走 definition 分段的管线（团队、任务画布）的用户消息拼装（自 `invocation` 拆出，文本不变）。"""

from __future__ import annotations

from typing import Any

from app.agent.orchestrator import decorate_request_with_plan
from app.agent.prompts.definition_keys import FOOT_PEER_MESSAGE, FOOT_PLUGIN_RESUME
from app.tools.conversation_peer import PEER_FOOT_GUIDE

from .contracts import MessageRequest
from .definition_message import requested_skills_value
from .message_builder import prepend_references
from .office_references import prepend_office_references
from .plugin_chip_references import prepend_plugin_chip_references


def _legacy_user_content(
    req: MessageRequest,
    confirmed_plan: dict[str, Any] | None,
    explicit_skills: list[str],
    dropped_images_notice: str,
) -> str:
    """团队与任务画布的用户消息：方案、点名技能、代码引用、丢图提示直接拼进用户输入。"""
    if req.system_origin == FOOT_PEER_MESSAGE:
        # 没有 foot 可写：说明直接前置，模型才分得清这是别的 Agent 来信而不是用户说的话。
        return f"{PEER_FOOT_GUIDE}\n{req.content}"
    if req.system_origin == FOOT_PLUGIN_RESUME:
        # 宿主常量拼的续跑说明自带来源，不再叠加方案 / 技能 / 引用。
        return req.content
    content = decorate_request_with_plan(req.content, confirmed_plan)
    requested = requested_skills_value(explicit_skills)
    if requested:
        content = f"{content}\n\n<requested_skills>\n{requested}\n</requested_skills>"
    # 与 head 的 references 键同序：代码块 → 同事内容 → Office 选区 → 插件包裹说明，再接用户输入。
    content = prepend_plugin_chip_references(content, req.plugin_chips)
    content = prepend_office_references(content, req.office_references)
    content = prepend_references(content, req.code_references, req.share_references, req.colleague_request)
    if dropped_images_notice:
        content = f"{dropped_images_notice}\n\n{content}"
    return content
