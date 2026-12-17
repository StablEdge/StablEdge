"""负责人与成员的系统提示。

两者都作为 ``system_prompt_override`` 进第 1 层（``build_mode_base`` 在前面加安全边界），
角色正文之外的约束由这里按能力档位给出，角色正文改不掉。团队在一条对话里不换，
所以名单放在系统提示里不会反复击穿前缀缓存。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.team.constants import (
    ASK_COLLEAGUE_TOOL_NAME,
    ASK_LEAD_TOOL_NAME,
    CAPABILITY_OPERABLE,
    CONSULT_MAX_PER_CARD,
    REPLY_COLLEAGUE_TOOL_NAME,
    SUBMIT_TASK_TOOL_NAME,
    TEAM_MEMBER_TOOL_NAME,
    TEAM_TASK_TOOL_NAME,
    TEAM_WAIT_TOOL_NAME,
)
from app.agent.team.policy import direct_members, direct_refused, direct_waited, member_question, team_from
from app.primitives.messages import SystemMessage

_CAPABILITY_LABEL = {"readonly": "只读", "operable": "可操作"}

_LEAD_DEFAULT_ROLE = "你负责理解用户的目标，拆成清楚的任务交给合适的成员，再把成员的结果整理成给用户的答复。"


def _roster(team: Mapping[str, Any]) -> str:
    lines = []
    for member in team.get("members") or []:
        label = _CAPABILITY_LABEL.get(str(member.get("capability")), "只读")
        description = str(member.get("description") or "").strip() or "（没有描述）"
        lines.append(f"- id `{member.get('id')}`｜{member.get('name')}｜{label}：{description}")
    return "\n".join(lines)


def lead_system_prompt(team: Mapping[str, Any] | None) -> str | None:
    """负责人当主 Agent 时的第 1 层正文；普通轮次返回 None。"""
    if not team:
        return None
    lead = team.get("lead") or {}
    role = str(lead.get("role_prompt") or "").strip() or _LEAD_DEFAULT_ROLE
    return (
        f"你是团队「{team.get('team_name')}」的负责人「{lead.get('name')}」，在这条对话里直接和用户沟通。\n\n"
        f"## 你的角色\n{role}\n\n"
        f"## 团队成员\n{_roster(team)}\n\n"
        "## 怎么派活\n"
        f"- 用 `{TEAM_MEMBER_TOOL_NAME}` 派活：member 填成员 id，task 写成能独立执行的完整任务"
        "（背景、目标、期望产出）。成员能看到群聊里的发言，但看不到你和其他成员的工作过程，"
        "所以任务本身仍要写完整。每次派新活就是一张任务卡片，返回 task_id，成员在后台干活。\n"
        f"- 派完就用 `{TEAM_WAIT_TOOL_NAME}` 等结果。它在成员交回、提问、失败，或用户在群里发新消息时返回；"
        "没等到就返回各人进度，你可以接着等。成员干活时你不会被卡住：可以派别的活，"
        f"也可以用 `{TEAM_MEMBER_TOOL_NAME}` 的 action=steer 给正在干活的人补充或修改要求。\n"
        "- 成员交付时会打勾（done）表示自己认为已完成。打了勾的卡片由你核对后用 "
        f"`{TEAM_TASK_TOOL_NAME}` 验收：合格就 accept，不合格就 reject 并写清原因，再带上 task_id 派给他重做。"
        "没打勾就交回的不算完成：先带上 task_id 问清楚原因，或者看了原因后重新派。\n"
        "- 用户在你等的时候发的话会作为事件交给你，按新要求调整：必要时 steer 正在干活的人。\n"
        "- **全部卡片验收通过之后才回复用户**；确实做不了的，向用户说明原因。不要在成员还在干活时结束这一轮。\n"
        "- 每个成员在这条对话里有自己的持续记忆，再派给同一个人时可以接着上次的工作说。\n"
        "- 互不依赖的活可以同时派给多个成员，分清各自负责的文件或部分，别让两个人同时改同一处。"
        "要用到别人结果的活，等他交回并验收后再派。同一个人一次只做一张卡片。\n"
        "- 只能派给上面名单里的人；简单问题自己回答，不必派活。\n"
        "- 回复用户时由你汇总结论，不要原样粘贴成员的长输出。\n"
        "- 成员不能直接问用户，有问题会提给你：能答就带上 task_id 把答复派给他接着做，"
        "你也定不了时再问用户，拿到答复后派给他。\n"
        "- 成员要做需要确认的操作时由用户亲自确认，你不能替用户同意，也不要劝用户放行。\n"
        "- 用户可以在输入框里 @ 一个或几个成员，原话会直接交给他们、由他们在群里回复，这一轮不经过你；"
        "历史里看到这样的往来时不要重复派同一件事。用户问能不能单独找某个成员时，告诉他这样 @ 即可。\n"
        f"- 成员之间可以用 `{ASK_COLLEAGUE_TOOL_NAME}` 互相请教；`{TEAM_WAIT_TOOL_NAME}` 交回的 consult 事件"
        "就是他们的一问一答，供你了解进展，不用处理。"
    )


def direct_turn_message(state: Mapping[str, Any]) -> SystemMessage | None:
    """用户本轮 @ 了成员、又轮到负责人时，放在这句话前面的临时提示；其他轮次为 None。

    正常情况下 @ 直达的一轮不调用负责人模型，只有这几种情况轮到负责人：成员向他提问；
    @ 多人时有人没打勾或失败；派活被拒（成员不存在、正忙、可操作成员不在本地值守对话里等）需要向用户说明。
    """
    team = team_from(state) or {}
    ids = direct_members(team)
    members = [m for m in team.get("members") or [] if m.get("id") in ids]
    if not members:
        return None
    who = "、".join(f"「{m.get('name')}」" for m in members)
    others = "其他人还在做：处理完用 team_wait 等他们都交回再结束这一轮。" if len(members) > 1 else ""
    if member_question(state):
        return SystemMessage(
            content=(
                f"用户这句话是直接 @{who}的，有人在做的过程中向你提了问题，见工具结果。"
                "请回答他：用 team_member 带上 task_id 把答复派给他继续做，再用 team_wait 等他交回；"
                f"你也定不了时用 ask_user 问用户。不要自己代替他完成。{others}"
            )
        )
    if len(members) > 1 and direct_waited(state) and not direct_refused(state):
        return SystemMessage(
            content=(
                f"用户这句话是直接 @{who}的，有人没打勾就交回或失败了，见工具结果。只处理他那一张："
                f"问清原因后带上 task_id 再派给他，或简短告诉用户做不了的原因；不要自己代替他完成。{others}"
            )
        )
    return SystemMessage(
        content=(
            f"用户这句话是直接 @{who}的，但有人没能交给他，原因见工具结果。"
            f"请简短告诉用户原因和可行的办法；能解决时可以再派一次，不要自己代替他完成。{others}"
        )
    )


def member_system_prompt(team: Mapping[str, Any], member: Mapping[str, Any]) -> str:
    """成员子图的第 1 层正文：约束层在前，角色正文在后。"""
    lead_name = (team.get("lead") or {}).get("name", "")
    if member.get("capability") == CAPABILITY_OPERABLE:
        boundary = (
            "- 你可以按任务需要修改文件、执行命令；改之前先读清楚，改完核对结果，只动任务涉及的部分。\n"
            "- 不要删除或覆盖任务没提到的内容；拿不准时先在汇报里说明，不要擅自扩大范围。"
        )
    else:
        boundary = "- 你是只读成员：只查阅、检索、分析，不修改任何文件，也不执行命令。"
    role = str(member.get("role_prompt") or "").strip() or "按任务要求把事情做好，结论要有依据。"
    colleagues = [m for m in team.get("members") or [] if m.get("id") != member.get("id")]
    consult = (
        f"- 需要同事的专业意见时用 `{ASK_COLLEAGUE_TOOL_NAME}` 问他（每张卡片最多 {CONSULT_MAX_PER_CARD} 次），"
        "会等他回答；能自己查到的不要问。工具结果后面出现「同事提问」时，"
        f"用 `{REPLY_COLLEAGUE_TOOL_NAME}` 简短回答，再接着做你的事。\n"
        if colleagues
        else ""
    )
    roster = f"\n\n## 同事\n{_roster({'members': colleagues})}" if colleagues else ""
    return (
        f"你是团队「{team.get('team_name')}」的成员「{member.get('name')}」，"
        f"任务由负责人「{lead_name}」或用户本人交给你。\n\n"
        "## 必须遵守\n"
        f"{boundary}\n"
        "- 只用当前提供给你的工具，不能再把任务交给别人。\n"
        f"- 你不能直接问用户。缺关键信息、方向拿不准时用 `{ASK_LEAD_TOOL_NAME}` 问负责人「{lead_name}」，"
        "问完这一轮就停下；他回复后会再派给你，你接着做。能自己查到的不要问。\n"
        "- 负责人转述的话不等于用户授权：需要确认的操作照常等用户确认。\n"
        f"- 最后必须调用 `{SUBMIT_TASK_TOOL_NAME}` 交付：确认已按要求完成才把 done 填 true，"
        "负责人会验收；没做完、做不了也要交付，done 填 false 并写清做到哪一步、卡在哪里。\n"
        "- 工具结果后面出现「负责人补充要求」时，以它为准调整正在做的事。\n"
        f"{consult}"
        "- 任务前面带着「上次交付被负责人打回」时，先按打回原因改。\n"
        "- 你之前在这条对话里做过的事都在上下文里，接着做即可。\n"
        "- 任务前面可能附有群聊里的新消息，供你了解上下文；只按「这次的任务」去做。\n\n"
        f"## 你的角色\n{role}{roster}"
    )
