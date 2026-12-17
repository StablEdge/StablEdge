"""把一次 subagent run 挂到后台：判定能否后台、事件改道、子树事件转发、收尾登记。"""

from __future__ import annotations

import asyncio
import contextvars
import json
import logging
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any

from app.agent.services.unattended_policy import META_HOST_BACKGROUND_WAKE, META_UNATTENDED
from app.api.agent.sse import SSE
from app.api.agent.stream_event_policy import APPROVAL_CARD_EVENTS, WORKER_SCOPED_CUSTOM_EVENTS
from app.runtime.detached_context import spawn_detached
from app.tools import delegate_admission as admission
from app.tools import delegate_background as bg
from app.tools.ask_user_source import SUBTREE_QUESTION_EVENTS, subtree_question_payload
from app.tools.delegate_cancel import SUBAGENT_CANCELLED_MESSAGE
from app.tools.delegate_constants import SUBAGENT_EVENT_WORKER_DONE
from app.tools.delegate_limits import subagent_concurrency

if TYPE_CHECKING:
    from app.tools.delegate_worktree import SandboxQueued

logger = logging.getLogger(__name__)

Emit = Callable[..., Awaitable[None]]

BACKGROUND_RUNNING_NOTE = (
    "子代理已在后台运行。继续做不依赖它结论的事；它的结论会自动送达："
    "你还在本轮时插在你下一步之前，本轮已结束时会自动唤醒新一轮。"
    "不要轮询、不要重复派发同一任务；它是 direct 的可写子代理时不要改它可能在改的文件。"
)
#: 分到沙箱时池满排队：held 的槽位多就提醒主 Agent 先合并或丢弃已交付的分支（方案 §2.4.1）。
QUEUED_HELD_NOTE = (
    "沙箱池已满，它在排队（第 {position} 位，{held} 个槽位被已交付的分支占着）。"
    "先 branch_merge 或 branch_delete 已交付的分支，槽位就会让出来。"
)


def queue_note(queued: SandboxQueued | None) -> str:
    """排队中的沙箱 run 附给主 Agent 的提醒；没排队或没有 held 槽位时为空。"""
    if queued is None or queued.held <= 0:
        return ""
    return QUEUED_HELD_NOTE.format(position=queued.position, held=queued.held)


def background_allowed(meta: dict[str, Any], parent_thread_id: str) -> bool:
    """后台跑的前提是结论有人送回主对话、唤醒新一轮。

    有人值守的会话由前端认领；无人值守的只有宿主承诺认领时（渠道回路）才行，任务中心这类
    没人接的运行放到后台，结论就永远停在内存里。
    """
    if not parent_thread_id or parent_thread_id == "detached":
        return False
    if meta.get(META_UNATTENDED):
        return bool(meta.get(META_HOST_BACKGROUND_WAKE))
    return True


def occupied_count(parent_thread_id: str) -> int:
    """已占用的后台名额：已登记在跑的，加上判定可以直接开、还在 prepare 的预留。"""
    return bg.running_count(parent_thread_id) + admission.background_reserved(parent_thread_id)


def background_limit_error(parent_thread_id: str) -> str | None:
    if occupied_count(parent_thread_id) < subagent_concurrency():
        return None
    return background_limit_json()


def background_limit_json() -> str:
    """后台名额已满的原错误（排队超时、队列满时也原样返回，便于回退）。"""
    limit = subagent_concurrency()
    return json.dumps(
        {
            "error": {
                "code": "background_limit",
                "message": f"本对话已有 {limit} 个后台子代理在跑；等其中一个送达结论后再派，或用 wait=true 同步执行",
            }
        },
        ensure_ascii=False,
    )


def stream_key(stream_id: str | None, parent_thread_id: str) -> str:
    return stream_id or parent_thread_id


def route_event(
    background: bool,
    spawn_key: str,
    parent_thread_id: str,
    event_name: str,
    payload: dict[str, Any],
    sse_type: str | None = None,
) -> bool:
    """派它的那一轮已经结束时，把事件收进后台缓冲并返回 True；否则交还调用方照常外发。

    ``worker_done`` 无论如何都多收一份：那一轮恰好在此刻结束时，外发的这帧可能已无人接收，
    卡片会一直停在「执行中」。前端按卡片状态去重。
    """
    if not background:
        return False
    alive = bg.stream_alive(spawn_key)
    if alive and event_name != SUBAGENT_EVENT_WORKER_DONE:
        return False
    bg.record_event(parent_thread_id, sse_type or event_name, payload)
    return not alive


def subtree_forwarder(
    emit: Emit, worker_fields: dict[str, Any], source_metadata: dict[str, Any] | None = None
) -> Callable[[str, dict], Awaitable[None]]:
    """后台子图不挂父流的回调，审批、提问卡与 worker 级的用量/压缩/重试事件经这里改由 delegate 外发。

    ``source_metadata`` 是子图 run 的 metadata（``subagent_worker_id`` / ``subagent_name`` 等），
    提问卡据此带上来源字段；转发来的事件本身不带 metadata。
    """

    async def _forward(name: str, data: dict) -> None:
        if name in SUBTREE_QUESTION_EVENTS:
            payload = subtree_question_payload(data, worker_fields, source_metadata or {})
            await emit(name, payload, sse_type=SSE.ASK_USER_QUESTION)
            return
        if name in APPROVAL_CARD_EVENTS:
            sse_type = APPROVAL_CARD_EVENTS[name]
        elif name in WORKER_SCOPED_CUSTOM_EVENTS:
            sse_type = WORKER_SCOPED_CUSTOM_EVENTS[name]
        else:
            return
        await emit(name, {**data, **worker_fields}, sse_type=sse_type)

    return _forward


def launch(
    job: bg.BackgroundJob,
    run: Awaitable[tuple[str, str]],
    context: contextvars.Context | None = None,
    queue_note: str = "",
    extra: dict[str, Any] | None = None,
) -> str:
    """登记并在后台跑起 run。``context`` 给定时在它里面跑（用户在标签页里续聊，沿用派发时的请求上下文）。

    一律脱开派发那一轮的 langchain 回调：子图不再把事件塞进那一轮的流，那一轮还在时的外发走 ``emit``。

    ``extra`` 覆盖回给主 Agent 的字段（排队派发的 ``status=queued``、排第几位、在等什么）。
    """
    bg.register(job)

    async def _runner() -> None:
        try:
            text, status = await run
        except asyncio.CancelledError:
            bg.finish(job.parent_thread_id, job.key, bg.STATUS_CANCELLED, SUBAGENT_CANCELLED_MESSAGE)
            admission.slot_freed(job.parent_thread_id)
            raise
        except Exception as error:
            logger.exception("Background subagent crashed")
            text, status = f"Subagent execution failed: {error}", bg.STATUS_ERROR
        bg.finish(job.parent_thread_id, job.key, status, text)
        # 先结算再叫醒：排队等后台名额的派发醒来时这一个已不算在跑。
        admission.slot_freed(job.parent_thread_id)

    job.task = spawn_detached(_runner(), context=context)
    payload = {
        "ok": True,
        "status": bg.STATUS_RUNNING,
        "worker_id": job.worker_id,
        "name": job.name,
        "note": f"{BACKGROUND_RUNNING_NOTE}{queue_note}",
    }
    return json.dumps({**payload, **(extra or {})}, ensure_ascii=False)
