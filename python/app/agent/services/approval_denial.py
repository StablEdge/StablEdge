"""确认卡没被放行（用户拒绝 / 超时）时交给模型的工具回执。

通用文案只说明「工具未执行」；``conversation(action="create")`` 另带自己的错误码
（``conversation_create_declined`` / ``conversation_create_timeout``），模型据此分清是用户
不同意还是没人处理，前端卡片也按回执里的 code 显示对应说明。长期记忆写入超时回
``MEMORY_APPROVAL_TIMEOUT``：要求本轮不重试（Q-286：超时后反复重发会把卡片越堆越多）。
"""

from __future__ import annotations

from typing import Any

from app.agent.services.memory_write_protocol import is_memory_write
from app.agent.services.tool_permissions import ApprovalOutcome
from app.tools.conversation_constants import (
    CONVERSATION_CREATE_DECLINED,
    CONVERSATION_CREATE_TIMEOUT,
    is_conversation_create,
)
from app.tools.memory_error_constants import MEMORY_APPROVAL_TIMEOUT_MESSAGE

# 设置项名称与前端 zh-CN 一致：settings.json 的 agent.cardTimeout.title / agent.cardTimeout.configure /
# agent.cardTimeout.waitForever（不限时按类别存在 card_timeouts 的 untimed_card_categories）。
# 12-01 起等待秒数与逐类一直等合在「确认卡等待时长」一行。
TIMEOUT_MESSAGE = (
    "审批确认卡超时未被处理，系统已取消本次 {tool_name} 工具调用；工具未执行。请重新发起并提醒用户及时确认，"
    "可在「设置 › 模型与 Agent › 安全」调长「确认卡等待时长」，或点「按类别…」把这类卡设为「一直等」。"
)
DENIED_MESSAGE = "用户拒绝了工具 '{tool_name}' 的执行请求；工具未执行。请换一种方式完成任务。"
CONVERSATION_CREATE_DENIED_MESSAGE = (
    "Error: {code}: Agent 新建对话被拒绝，任务没有转交出去，新对话也没有创建。"
    "如果确实需要，请向用户说明要新建的对话与任务后再试。"
)


def conversation_create_rejection(timed_out: bool) -> str:
    """确认卡拒绝 / 超时的回执：给模型一个能认的错误码，而不是一句「用户拒绝了」。"""
    code = CONVERSATION_CREATE_TIMEOUT if timed_out else CONVERSATION_CREATE_DECLINED
    return CONVERSATION_CREATE_DENIED_MESSAGE.format(code=code)


def denial_message(tool_name: str, args: dict[str, Any], outcome: ApprovalOutcome) -> str:
    """用户未放行时的工具回执：新建对话带自己的错误码，其余用通用的拒绝 / 超时文案。"""
    timed_out = outcome is ApprovalOutcome.TIMEOUT
    if is_conversation_create(tool_name, args):
        return conversation_create_rejection(timed_out)
    if timed_out and is_memory_write(tool_name, args):
        return MEMORY_APPROVAL_TIMEOUT_MESSAGE
    return (TIMEOUT_MESSAGE if timed_out else DENIED_MESSAGE).format(tool_name=tool_name)
