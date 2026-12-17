"""Planner 输入上下文护栏(harness start 节点与 Plan 模式共用)。

规划调用都是非流式的单次 JSON 请求,历史里的大产物 / 工具结果原样灌进去会把
payload 撑大、确定性触发 model-hub 502,工具结构被截断还会留下孤儿
``tool_result``(上游 400)。根因见
docs/archive/review-logs/2026-06/2026-06-15-harness-second-turn-retry-root-cause.md。
"""

from __future__ import annotations

from app.agent.constants import (
    HARNESS_PLANNER_CONTEXT_MAX_CHARS,
    HARNESS_PLANNER_MSG_MAX_CHARS,
    HARNESS_PLANNER_TRUNCATION_SUFFIX,
    HARNESS_START_HISTORY_TAIL,
)
from app.agent.context.tool_turns import flatten_tool_turns, repair_pairing, validate_pairing
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage


def _message_text(content: object) -> str:
    """把消息 content 归一为纯文本(多模态 / 结构化 content 统一 str 化)。"""
    return content if isinstance(content, str) else str(content)


def _rebuild_truncated(msg: BaseMessage, content: str) -> BaseMessage:
    """重建为同类型消息但只保留截断后的纯文本。

    刻意剥离 ``tool_calls`` / ``additional_kwargs`` 等重负载:planner 只需对话
    语义("用户当前要做什么 + 近况"),不需要工具调用结构。入参已经过
    ``flatten_tool_turns``,不会再有 ``ToolMessage``。
    """
    if isinstance(msg, AIMessage):
        return AIMessage(content=content)
    if isinstance(msg, SystemMessage):
        return SystemMessage(content=content)
    return HumanMessage(content=content)


def build_planner_context(messages: list[BaseMessage]) -> list[BaseMessage]:
    """构造受控的 planner 输入:折平工具回合 + 取尾窗 + 逐条截断 + 整体封顶。

    ``flatten_tool_turns`` 先把"调用 + 全部结果"折成一条纯文本 assistant 消息,
    ``tool_use``/``tool_result`` 结构整体消失,不可能再切出孤儿结果。折平之后从
    最新往旧遍历(新消息优先保额度),每条按 ``HARNESS_PLANNER_MSG_MAX_CHARS``
    截断,整体不超过 ``HARNESS_PLANNER_CONTEXT_MAX_CHARS``。
    """
    flattened = flatten_tool_turns(messages)
    tail = flattened[-HARNESS_START_HISTORY_TAIL:]
    bounded: list[BaseMessage] = []
    budget = HARNESS_PLANNER_CONTEXT_MAX_CHARS
    for msg in reversed(tail):
        if budget <= 0:
            break
        text = _message_text(msg.content)
        cap = min(HARNESS_PLANNER_MSG_MAX_CHARS, budget)
        if len(text) > cap:
            text = text[:cap] + HARNESS_PLANNER_TRUNCATION_SUFFIX
        budget -= min(len(text), cap)
        bounded.append(_rebuild_truncated(msg, text))
    bounded.reverse()
    return bounded


def build_plan_mode_context(messages: list[BaseMessage]) -> list[BaseMessage]:
    """Plan 模式的规划输入:历史走 ``build_planner_context`` 护栏,本轮需求原样保留。

    与 harness start 不同,Plan 模式下本轮用户输入就是待规划的需求本身(常是
    粘贴的长需求 / 规格),按单条上限截断会直接丢掉规划依据;它只有一条、
    体量由用户输入决定,不是随会话增长的历史产物,所以不进截断。
    """
    if not messages or not isinstance(messages[-1], HumanMessage):
        return _paired(build_planner_context(messages))
    return _paired([*build_planner_context(messages[:-1]), messages[-1]])


def _paired(messages: list[BaseMessage]) -> list[BaseMessage]:
    """发送前配对兜底:折平后理应没有工具结构,这里防"以后有人加回工具消息"的回归。"""
    if validate_pairing(messages).ok:
        return messages
    repaired, _ = repair_pairing(messages)
    return repaired


__all__ = ["build_plan_mode_context", "build_planner_context"]
