"""等待中的确认卡被「唤醒复查」：别的卡刚写下放行规则，这张卡可能已经不用再问人。

唤醒（`ToolPermissionManager.nudge`）只是让等待方先跑一次调用方给的 ``recheck``：

- ``recheck`` 返回 True：视为已放行，卡片按批准落定，不再等用户；
- 返回 False：还要问人，**同一张卡**接着等，截止时间不变，不另弹新卡；
- 复查期间用户点了卡片：以用户的选择为准（复查已放行的除外，那时工具已经跑过）。

本模块不持有任何策略：唤醒谁、复查什么都由调用方（MCP 见 ``mcp_approval``）决定。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from app.agent.services.approval_pending import PendingApproval
from app.agent.services.card_timeouts import CardDeadline, resume_deadline, wait_answered

#: 唤醒后的复查：True 表示已不需要问人（调用方已拿到结果）。
Recheck = Callable[[], Awaitable[bool]]


async def wait_with_recheck(pending: PendingApproval, deadline: CardDeadline, recheck: Recheck | None) -> bool:
    """等到用户作答或复查放行返回 True；截止时间先到返回 False。"""
    while True:
        answered = await wait_answered(pending.event, deadline)
        if not answered or pending.answered or not pending.nudged:
            return answered
        pending.nudged = False
        if recheck is not None and await recheck():
            pending.approved = True
            pending.released = True
            return True
        if pending.answered:
            return True
        if not pending.nudged:
            pending.event.clear()
        resume_deadline(deadline)
