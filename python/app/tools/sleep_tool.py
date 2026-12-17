"""``sleep`` 工具：Agent 答应用户「过一段时间再做」时挂一个定时唤醒，到点自动续上。

计时、送达、唤醒都在 ``sleep_background``（复用后台子代理设施，kind=``sleep``）。
"""

from __future__ import annotations

import uuid

from app.primitives.config import RunnableConfig
from app.primitives.tools import tool
from app.runtime.context import current_stream_id, current_thread_id, current_tool_call_id
from app.tools import sleep_background
from app.tools.delegate_background_launch import stream_key
from app.tools.sleep_constants import SLEEP_TOOL_NAME


@tool(SLEEP_TOOL_NAME)
async def sleep(
    seconds: int,
    reason: str,
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    """Schedule a wake-up for this conversation: after ``seconds`` you are woken automatically with ``reason``.

    Use it whenever you tell the user you will do something later ("check again in 20 minutes"); saying it
    without calling sleep means nothing will happen. If you can wait for a concrete event instead, use that
    event's wait (terminal wait with background=true, cicd wait, subagent results arrive by themselves);
    never poll with sleep.

    The call returns immediately; you may end the turn. When the time is up, the system delivers a message
    with the time you scheduled it, the planned duration and your reason, telling you to continue the plan
    (inserted before your next step if you are still working, otherwise it starts a new turn). If the user
    sent messages meanwhile the sleep still fires and the message says so. The user can cancel it with the
    ✕ on the bar above the input box; then nothing is delivered. Pending sleeps live in memory only and are
    lost when the app restarts (rescheduling a timer nobody may still want after a restart is worse than
    asking again).

    Args:
        seconds: how long to sleep, 10 to 3600 (60 minutes). For longer waits, sleep in segments and
            schedule the next one when woken.
        reason: required; what you will do when woken, in the user's language. Shown to the user on the
            bar ("wakes at HH:MM: <reason>") and returned verbatim on wake-up.

    Returns:
        JSON receipt ``{"ok": true, "background": true, "wake_at": "HH:MM", ...}``; on failure
        ``{"error": {"code", "message"}}`` with code ``reason_required`` / ``sleep_too_short`` /
        ``sleep_too_long`` / ``background_limit`` (at most 3 per conversation) / ``background_unavailable``
        (unattended runs with nobody to receive the wake-up).
    """
    parent_thread_id = current_thread_id.get() or ""
    meta = (config or {}).get("metadata") or {}
    return await sleep_background.start(
        seconds=int(seconds),
        reason=reason or "",
        worker_id=current_tool_call_id.get() or f"sleep-{uuid.uuid4().hex}",
        parent_thread_id=parent_thread_id,
        stream_id=stream_key(current_stream_id.get(), parent_thread_id),
        meta=meta,
    )


ALL_SLEEP_TOOLS = [sleep]
