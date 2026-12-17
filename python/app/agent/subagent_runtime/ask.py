"""ask_main：子代理向主 Agent 提问并等回答；reply：主 Agent 回答（方案 §2.5）。

等答部分照 ``ask_user_tool`` 的样式另写一份（不共用它的注册表）：问题挂在运行中 run 的登记上，
同时作为 ``KIND_QUESTION`` 登记进后台送达表——主 Agent 还在这一轮里时，下一次工具返回后由
``background_inbox`` 送进去；这一轮已结束时由前端 / 渠道认领后唤醒新一轮，多个同时到达的提问
合进同一次唤醒。120 秒没有回答就让子代理按最合理的假设继续；之后到的回答改作插话送达。

只挂给后台运行（``wait=false``）且 ``dialog=true`` 的子代理：``wait=true`` 时主 Agent 阻塞在这次
工具调用里，没法回答。
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid

from pydantic import BaseModel, Field

from app.agent.eventbus.constants import META_WORKER_ID
from app.agent.prompts.definition_keys import FROM_MAIN
from app.agent.runtime.run_config import METADATA_PARENT_THREAD_ID
from app.agent.subagent_runtime import registry
from app.agent.subagent_runtime.constants import (
    ASK_MAIN_HOLD_SECONDS,
    ASK_MAIN_MAX_OPTIONS,
    ASK_MAIN_MAX_PER_RUN,
    ASK_MAIN_TIMEOUT_SECONDS,
    ASK_MAIN_TOOL_NAME,
    ERR_NOT_WAITING,
    OUTCOME_ANSWER_AS_STEER,
    OUTCOME_ANSWERED,
    OUTCOME_DELIVERED,
    OUTCOME_HELD,
    PHASE_RUNNING,
    PHASE_WAITING,
)
from app.agent.subagent_runtime.inbox import announce, post_steer
from app.agent.subagent_runtime.registry import LiveRun, PendingAsk
from app.primitives.config import RunnableConfig
from app.primitives.tools import StructuredTool
from app.tools import delegate_background as bg

logger = logging.getLogger(__name__)

ASSUME_TEXT = "未获回答。请按最合理的假设继续，并在交付里注明这个假设。"
LIMIT_TEXT = f"本次任务已提问 {ASK_MAIN_MAX_PER_RUN} 次，达到上限。请按最合理的假设继续，并在交付里注明这些假设。"
NO_CHANNEL_TEXT = "当前无法向主 Agent 提问（子代理不在可对话的后台运行中）。请按最合理的假设继续。"
BUSY_TEXT = "Error: 你已有一个问题在等主 Agent 回答，等它有结果后再问下一个。"
EMPTY_TEXT = "Error: ask_main 需要非空的 question。"


def format_question(run: LiveRun, ask: PendingAsk) -> str:
    """送给主 Agent 的提问正文（轮内送达与唤醒共用）。"""
    lines = [ask.question]
    if ask.options:
        lines.append(
            "Candidate answers: "
            + "; ".join(f"{chr(ord('A') + index)}. {option}" for index, option in enumerate(ask.options))
        )
    deadline = time.strftime("%H:%M:%S", time.localtime(_deadline(ask)))
    lines.append(
        f'Answer with subagent_tool(action="reply", worker_id="{run.worker_id}", question_id="{ask.question_id}", message=...). '
        f" If there is no answer by {deadline} (local time), it continues on assumptions, and later answers arrive as interjections. "
        "Optional: when the user needs to decide, first add hold=true with the same worker_id / question_id to extend the wait to "
        f"{ASK_MAIN_HOLD_SECONDS // 60} minutes after the question, then ask the user with ask_user and reply with the answer."
    )
    return "\n".join(lines)


def _deadline(ask: PendingAsk) -> float:
    return ask.deadline or ask.asked_at + ASK_MAIN_TIMEOUT_SECONDS


async def _wait_answer(ask: PendingAsk) -> None:
    """等到回答或截止时间；等待中截止时间被 ``hold`` 延长时接着等。超时抛 ``TimeoutError``。"""
    while True:
        remaining = _deadline(ask) - time.time()
        if remaining <= 0:
            raise TimeoutError
        try:
            await asyncio.wait_for(ask.event.wait(), remaining)
            return
        except TimeoutError:
            if _deadline(ask) <= time.time():
                raise


def _post_question(run: LiveRun, ask: PendingAsk) -> str:
    job = bg.BackgroundJob(
        run.parent_thread_id,
        run.worker_id,
        run.name,
        run.title,
        stream_id="",
        kind=bg.KIND_QUESTION,
        job_id=f"{run.worker_id}:{ask.question_id}",
        status=bg.STATUS_DONE,
        answer=format_question(run, ask),
        finished_at=time.time(),
    )
    bg.register(job)
    return job.key


def _identity(config: RunnableConfig | None) -> tuple[str, str]:
    meta = (config or {}).get("metadata") or {}
    return str(meta.get(METADATA_PARENT_THREAD_ID) or ""), str(meta.get(META_WORKER_ID) or "")


class AskMainInput(BaseModel):
    question: str = Field(
        description="The question for the main Agent: state the point of disagreement and how it affects the result."
    )
    options: list[str] | None = Field(
        default=None,
        description=f'Optional candidate answers (at most {ASK_MAIN_MAX_OPTIONS}), e.g. ["keep the old API", "replace it"].',
    )


async def _ask_main(
    question: str,
    options: list[str] | None = None,
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    parent_thread_id, worker_id = _identity(config)
    run = registry.live_run(parent_thread_id, worker_id)
    if run is None or not run.dialog:
        return NO_CHANNEL_TEXT
    if not question.strip():
        return EMPTY_TEXT
    if run.question is not None:
        return BUSY_TEXT
    if run.asks >= ASK_MAIN_MAX_PER_RUN:
        return LIMIT_TEXT
    run.asks += 1
    clean = [option.strip() for option in options or [] if option and option.strip()][:ASK_MAIN_MAX_OPTIONS]
    ask = PendingAsk(question_id=uuid.uuid4().hex, question=question.strip(), options=clean)
    run.question, run.phase = ask, PHASE_WAITING
    answered = False
    job_id = ""
    try:
        # 登记和外发也在 try 里：外发时被取消，finally 照样撤回提问，不会多唤醒一次。
        job_id = _post_question(run, ask)
        await announce(run, {"question": {"question_id": ask.question_id, "question": ask.question, "options": clean}})
        await _wait_answer(ask)
        answered = True
    except TimeoutError:
        # 超时与回答同时到达：reply 已告诉主 Agent「已回答」，这里就按回答处理。
        answered = ask.event.is_set()
        if not answered:
            logger.info("ask_main timed out worker_id=%s", worker_id)
    finally:
        ask.closed = True
        run.question, run.phase = None, PHASE_RUNNING
        run.last_ask = ask
        run.last_ask_timed_out = not answered
        if job_id:
            bg.withdraw(parent_thread_id, job_id)
    reply = {"question_id": ask.question_id, "text": ask.answer if answered else "", "timed_out": not answered}
    await announce(run, {"answer": reply})
    return f"主 Agent 回答：{ask.answer}" if answered else ASSUME_TEXT


async def reply(parent_thread_id: str, key: str, text: str, question_id: str = "") -> str:
    """主 Agent 回答提问，返回结果码。

    只认提问里给出的那一轮 worker_id（不走实例映射，旧一轮的迟到回答不会投给新一轮）。
    带了 question_id 且不是当前在等的问题、或上一个问题已超时时，回答改作迟到插话。
    """
    run = registry.live_run(parent_thread_id, key)
    if run is None or not run.dialog:
        return ERR_NOT_WAITING
    pending = run.question
    if pending is not None and not pending.closed and (not question_id or question_id == pending.question_id):
        pending.answer = text
        pending.event.set()
        return OUTCOME_ANSWERED
    last = run.last_ask
    late = last is not None and run.last_ask_timed_out and (not question_id or question_id == last.question_id)
    if not late:
        return ERR_NOT_WAITING
    outcome = await post_steer(parent_thread_id, run.worker_id, text, FROM_MAIN, late_answer=True)
    return OUTCOME_ANSWER_AS_STEER if outcome == OUTCOME_DELIVERED else outcome


def hold(parent_thread_id: str, key: str, question_id: str = "") -> tuple[str, float]:
    """主 Agent 要先问用户：把还在等的问题延长到提问后 ``ASK_MAIN_HOLD_SECONDS``（重复调用不再延长）。

    返回 ``(结果码, 新的截止时间)``；问题已结束或 question_id 对不上时为 ``not_waiting``。
    """
    run = registry.live_run(parent_thread_id, key)
    pending = run.question if run is not None and run.dialog else None
    if pending is None or pending.closed or (question_id and question_id != pending.question_id):
        return ERR_NOT_WAITING, 0.0
    pending.deadline = max(_deadline(pending), pending.asked_at + ASK_MAIN_HOLD_SECONDS)
    return OUTCOME_HELD, pending.deadline


ask_main = StructuredTool.from_function(
    coroutine=_ask_main,
    name=ASK_MAIN_TOOL_NAME,
    description=(
        "Ask the main Agent that dispatched you a question and wait for the answer (you pause until it answers or times out). "
        "Ask only where there is a disagreement that clearly affects the result; do not ask what you can find out or decide by common sense. "
        f"At most {ASK_MAIN_MAX_PER_RUN} times per task; with no answer in {ASK_MAIN_TIMEOUT_SECONDS} seconds, continue on the most reasonable assumption "
        "and note the assumption in your delivery. You cannot ask the user; the main Agent decides whether to ask the user about decisions that need them."
    ),
    args_schema=AskMainInput,
)
