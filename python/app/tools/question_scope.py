"""待确定表工具的适用范围：本轮 `question_scope.eligible` 为真、且不是子代理。

宿主判定（只认 UI 上关联成主对话 / 协作对话；只靠 peer 收发消息的普通对话不算）随
`MessageRequest.question_scope` 下发，sidecar 只消费结果；子代理（含团队成员）跑在主对话的
thread 上，一律不给，免得冒充主对话提问：子代理的问题走 ask_main 问主 Agent，不入表，
它的 ask_user 卡（含冒泡到父对话的）也不镜像入表。
同一判断用在三处：agent 节点 bind 前、`tool_search` 的可见目录、工具执行时的守门。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.nodes.agent_subagent_catalog import subagent_context
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool
from app.tools.question_constants import QUESTION_ELIGIBLE_KEY, QUESTION_TOOL_NAMES


def is_subagent_run(state: Mapping[str, Any], config: RunnableConfig | None = None) -> bool:
    """与 `conversation_peer._is_subagent` 同一判据：state 或 run metadata 里带子代理身份。"""
    context = subagent_context(dict(state), config)
    return bool(context["worker_id"] or context["instance_thread_id"])


def question_tools_enabled(state: Mapping[str, Any], config: RunnableConfig | None = None) -> bool:
    """本轮主 Agent 是否注册 question_ask / question_list / question_resolve。"""
    return bool(state.get(QUESTION_ELIGIBLE_KEY)) and not is_subagent_run(state, config)


def filter_question_tools(
    tools: list[BaseTool], state: Mapping[str, Any], config: RunnableConfig | None = None
) -> list[BaseTool]:
    """不在适用范围时去掉三个工具；在范围内原样返回（常驻，不进延迟工具）。"""
    if question_tools_enabled(state, config):
        return tools
    return [tool for tool in tools if tool.name not in QUESTION_TOOL_NAMES]
