"""后台子代理结论的送达点：主 agent 每次从工具回到思考前，把已做完的结论插进上下文。

没有待送达的结论时是空操作。每份结论只送达一次（``delegate_background.take_finished``），
本轮送不到的（主 agent 已经收尾，或本轮已被用户中止）由前端认领后自动唤醒新一轮。
每条注入的送达消息同时外发 ``midround_delivery_applied``（见 ``midround_delivery``），前端据此落一条
系统轮段，界面上与轮末送达同样画成提示条并标明「轮中送达」。

后台子代理的 ``ask_main`` 提问（``KIND_QUESTION``）走同一条路：轮内写进 foot 的 ``subagent_question``，
唤醒轮和结论合在同一条消息里（唤醒轮只有 ``subagent_results`` 一个来源）。

另一条对话的 Agent 插的话（``peer_steer_inbox``）与用户在主对话运行中插的话（``user_steer_inbox``）
也在这里送达，顺序是：系统送达 → 来信 → 用户。用户的话最后到，模型继续前看到的是用户最新的意思。
"""

from __future__ import annotations

from typing import Any, Optional

from app.agent.nodes.midround_delivery import announce, build_delivery, stream_stopping
from app.agent.nodes.peer_steer_inbox import take_peer_steers
from app.agent.nodes.system_message import FOOT_SUBAGENT_QUESTION, FOOT_SUBAGENT_RESULTS, system_message
from app.agent.nodes.user_steer_inbox import take_user_steers
from app.agent.state import AgentState
from app.primitives.config import RunnableConfig
from app.runtime.context import current_thread_id
from app.tools import delegate_background as bg

_STATUS_LABELS = {
    bg.STATUS_DONE: "done",
    bg.STATUS_ERROR: "failed",
    bg.STATUS_CANCELLED: "stopped by the user",
    bg.STATUS_TIMEOUT: "timed out",
}

SUBAGENT_HEADER = (
    "[Background subagent results] Below are the conclusions of subagents you sent to the background "
    "(delivered by the system, not a new user message):"
)
TASK_HEADER = (
    "[Background task results] Below are the results of subagents / terminal waits you put in the background "
    "(delivered by the system, not a new user message):"
)
QUESTION_HEADER = (
    "[Subagent question] A subagent you sent to the background has paused and is waiting for your answer "
    "(delivered by the system, not a new user message):"
)
QUESTION_FOOTER = (
    "After answering, continue your own work. "
    "When the user needs to decide, ask the user first, then reply the user's answer to it."
)
NO_CONCLUSION = "(no conclusion produced)"
RESULTS_FOOTER = (
    "Continue with these conclusions: keep going on unfinished work; "
    "when everything is done, give the user one consolidated answer."
)


def _elapsed_label(elapsed_ms: int) -> str:
    seconds = max(0, elapsed_ms // 1000)
    minutes, seconds = divmod(seconds, 60)
    return f"{minutes}:{seconds:02d}"


def _heading_title(item: dict[str, Any]) -> str:
    """标题写进单行的 ``### 名称「标题」…`` 里：换行、制表等空白压成单个空格（兜底各种来源的标题）。"""
    return " ".join(str(item.get("title")).split())


def _split_questions(results: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    questions = [item for item in results if item.get("kind") == bg.KIND_QUESTION]
    return questions, [item for item in results if item.get("kind") != bg.KIND_QUESTION]


def format_subagent_questions(questions: list[dict[str, Any]]) -> str:
    parts = [QUESTION_HEADER]
    for item in questions:
        parts.append(
            f'### {item.get("name")} "{_heading_title(item)}" asks\nworker_id: {item.get("worker_id")}\n\n{item.get("answer")}'
        )
    parts.append(QUESTION_FOOTER)
    return "\n\n".join(parts)


def format_background_results(results: list[dict[str, Any]]) -> str:
    """唤醒轮正文：结论在前，提问在后。"""
    questions, finished = _split_questions(results)
    sections = [_format_finished(finished)] if finished else []
    if questions:
        sections.append(format_subagent_questions(questions))
    return "\n\n".join(sections)


def _format_finished(results: list[dict[str, Any]]) -> str:
    only_subagents = all(item.get("kind", bg.KIND_SUBAGENT) == bg.KIND_SUBAGENT for item in results)
    parts = [SUBAGENT_HEADER if only_subagents else TASK_HEADER]
    for item in results:
        status = _STATUS_LABELS.get(str(item.get("status")), str(item.get("status")))
        parts.append(
            f'### {item.get("name")} "{_heading_title(item)}" · {status} · took {_elapsed_label(int(item.get("elapsed_ms") or 0))}\n'
            f"worker_id: {item.get('worker_id')}\n\n{item.get('answer') or NO_CONCLUSION}"
        )
    parts.append(RESULTS_FOOTER)
    return "\n\n".join(parts)


def make_background_inbox_node():
    # config 注解只能写 Optional[RunnableConfig]（见 test_node_config_annotations）。
    async def background_inbox(
        state: AgentState,
        config: Optional[RunnableConfig] = None,  # noqa: UP045
    ) -> dict[str, Any]:
        thread_id = current_thread_id.get() or ""
        # 已中止的轮不再取结论：留给轮末唤醒轮送达，不注入一条没人接着用的消息。
        results = bg.take_finished(thread_id) if thread_id and not stream_stopping(thread_id) else []
        # 插话排在系统送达之后：模型先看到结论，再看到来信，最后是用户最新的话。
        questions, finished = _split_questions(results)
        messages: list[Any] = []
        update: dict[str, Any] = {}
        for key, text, items in (
            (FOOT_SUBAGENT_RESULTS, _format_finished(finished) if finished else "", finished),
            (FOOT_SUBAGENT_QUESTION, format_subagent_questions(questions) if questions else "", questions),
        ):
            if text:
                message, seen_update = system_message({**state, **update}, key, text)
                messages.append(message)
                update.update(seen_update)
                await announce(build_delivery(text, str(message.content), items), config)
        peer_messages, peer_update = await take_peer_steers({**state, **update}, config)
        messages.extend(peer_messages)
        update.update(peer_update)
        messages.extend(await take_user_steers({**state, **update}, config))
        if not messages:
            return {}
        return {"messages": messages, **update}

    return background_inbox
