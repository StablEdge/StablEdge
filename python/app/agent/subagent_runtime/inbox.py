"""子代理收件箱：运行中插话的投递与送达（方案 §2.2）。

借鉴 Team 收件箱的思路、独立实现：主 Agent（``subagent_tool(action="steer")``）或用户（子代理
标签页）把补充要求投进运行中子代理的收件箱；子代理每次工具调用返回后，``tool_node`` 调
``append_steer_messages`` 把新到的插话作为消息接在这批工具结果之后，子代理下一步思考就能看到，
正在执行的工具不打断。

送达形态：分段管线里是一条带 body 的消息——head 的 ``from`` 标明来自用户还是主 Agent，foot 的
``subagent_steer`` 说明这是运行中补充；不分段（带记忆的子代理）时退回带标记的纯文本。
这样不改 ``definition-reminder`` 的键白名单，也不动 system 里的分段说明。
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Mapping
from typing import Any

from app.agent.eventbus.constants import META_WORKER_ID
from app.agent.nodes.system_message import FOOT_SUBAGENT_STEER, legacy_system_text
from app.agent.prompts.definition import SEEN_STATE_KEY, compose_message
from app.agent.prompts.definition_keys import FROM_USER, HEAD_FROM, HEAD_TIME
from app.agent.runtime.run_config import METADATA_PARENT_THREAD_ID
from app.agent.subagent_runtime import registry
from app.agent.subagent_runtime.constants import (
    ERR_MESSAGE_REQUIRED,
    ERR_MESSAGE_TOO_LONG,
    ERR_NOT_RUNNING,
    ERR_NOT_STEERABLE,
    OUTCOME_DELIVERED,
    SUBAGENT_MESSAGE_MAX_CHARS,
)
from app.agent.subagent_runtime.registry import LiveRun, Steer
from app.primitives.messages import HumanMessage

logger = logging.getLogger(__name__)

STEER_FOOT_NOTE = (
    "This is an extra request you received while running; it is not a new task. "
    "Do not redo finished work; adjust your next steps with it."
)
LATE_ANSWER_FOOT_NOTE = (
    "This is a late answer to the question you asked with ask_main (it had timed out and you continued on assumptions). "
    "Check whether the work already done needs correcting by it."
)
_SOURCE_LABELS = {FROM_USER: "the user"}
_DEFAULT_SOURCE_LABEL = "the main Agent"


def message_error(text: str) -> str | None:
    """插话 / 续聊正文的校验；通过时返回 ``None``，否则返回错误码。"""
    if not text.strip():
        return ERR_MESSAGE_REQUIRED
    if len(text) > SUBAGENT_MESSAGE_MAX_CHARS:
        return ERR_MESSAGE_TOO_LONG
    return None


def source_label(source: str) -> str:
    return _SOURCE_LABELS.get(source, _DEFAULT_SOURCE_LABEL)


async def announce(run: LiveRun, fields: dict[str, Any]) -> None:
    """外发一帧带当前 phase 的 ``worker_state``；界面据此在子代理标签里记下这条来回。"""
    try:
        await run.emit_state(run.phase, fields)
    except Exception:
        logger.debug("Failed to announce subagent dialog event", exc_info=True)


async def post_steer(parent_thread_id: str, key: str, text: str, source: str, *, late_answer: bool = False) -> str:
    """投递一条插话，返回结果码：``delivered`` / ``not_running`` / ``not_steerable``。"""
    run = registry.resolve_live(parent_thread_id, key)
    if run is None:
        return ERR_NOT_RUNNING
    # 迟到回答是它自己问的问题的答案，不受「是否接受插话」限制。
    if not run.steerable and not late_answer:
        return ERR_NOT_STEERABLE
    steer = Steer(text=text, source=source, late_answer=late_answer)
    run.steers.append(steer)
    # steer_id 让界面在后台事件回放时识别同一条插话，不重复写入。
    fields = {"text": text, "source": source, "late_answer": late_answer, "steer_id": uuid.uuid4().hex}
    await announce(run, {"steer": fields})
    logger.info("subagent steer queued worker_id=%s source=%s", run.worker_id, source)
    return OUTCOME_DELIVERED


def drain_steers(parent_thread_id: str, worker_id: str) -> list[Steer]:
    run = registry.live_run(parent_thread_id, worker_id)
    if run is None or not run.steers:
        return []
    steers, run.steers = run.steers, []
    return steers


def steer_message(state: Mapping[str, Any], steer: Steer) -> HumanMessage:
    """一条插话发给子代理模型的消息。"""
    note = LATE_ANSWER_FOOT_NOTE if steer.late_answer else STEER_FOOT_NOTE
    if not isinstance(state.get(SEEN_STATE_KEY), Mapping):
        text = f"(from {source_label(steer.source)}) {steer.text}\n\n{note}"
        return HumanMessage(content=legacy_system_text(FOOT_SUBAGENT_STEER, text))
    from app.api.agent.definition_message import time_value

    head = {HEAD_TIME: time_value(), HEAD_FROM: steer.source}
    return HumanMessage(content=compose_message(head=head, body=steer.text, foot={FOOT_SUBAGENT_STEER: note}))


def append_steer_messages(state: Mapping[str, Any], update: dict[str, Any], config: Any = None) -> None:
    """``tool_node`` 的钩子：子代理有新插话时接在本批工具结果之后。主图与 Team 成员是空操作。

    子代理身份由 delegate 写在运行 config 的 metadata 里（``delegate_run_config``），``AgentState``
    没有声明这些键，只读 state 永远是空值；state 优先只为兼容显式注入的调用方。
    """
    metadata = config.get("metadata") if isinstance(config, Mapping) else None
    metadata = metadata if isinstance(metadata, Mapping) else {}
    worker_id = str(state.get(META_WORKER_ID) or metadata.get(META_WORKER_ID) or "")
    parent_thread_id = str(state.get(METADATA_PARENT_THREAD_ID) or metadata.get(METADATA_PARENT_THREAD_ID) or "")
    if not worker_id or not parent_thread_id:
        return
    steers = drain_steers(parent_thread_id, worker_id)
    if not steers:
        return
    update["messages"] = [*(update.get("messages") or []), *(steer_message(state, steer) for steer in steers)]


def leftover_note(steers: list[Steer]) -> str:
    """子代理结束前没来得及看到的插话，附在结果里如实告诉主 Agent。"""
    if not steers:
        return ""
    lines = "\n".join(f"- (from {source_label(steer.source)}) {steer.text}" for steer in steers)
    return f"Note: these interjections arrived while the subagent was already wrapping up, and it did not see them:\n{lines}"
