"""确认 / 询问卡片的限时策略：按类别决定等用户多久，部分类别可设为不限时。

每张卡片在发出时归入一个类别（见 [`CARD_TIMEOUT_CATEGORIES`]）。类别若在
``config.untimed_card_categories`` 里，就一直等到用户作答；否则按调用方给的秒数超时。

等待用 [`CardDeadline`] 而不是 ``asyncio.wait_for``：用户在卡片上（或设置页）把某类
改成不限时后，[`release_untimed`] 会撤掉同类正在等待的卡片的截止时间，当前这张也立刻
不再倒计时，不必等下一张才生效。反方向（改回限时）只影响之后发出的卡片——已经告诉用户
"不限时"的卡片不该突然开始倒数。
"""

from __future__ import annotations

import asyncio
import contextlib
from dataclasses import dataclass, field

CARD_CATEGORY_FILE_EDIT = "file_edit"
CARD_CATEGORY_SHELL = "shell"
CARD_CATEGORY_SKILL_SCRIPT = "skill_script"
CARD_CATEGORY_INSTALL = "install"
CARD_CATEGORY_MEMORY = "memory"
CARD_CATEGORY_RULE_PROPOSAL = "rule_proposal"
CARD_CATEGORY_BROWSER = "browser"
CARD_CATEGORY_ASK_USER = "ask_user"
CARD_CATEGORY_OTHER = "other"
#: 对话定时登记卡：要读完接下来几次、prompt 全文并选去处 / 权限档，恒不限时（不进设置页穿梭框）。
CARD_CATEGORY_SCHEDULE = "schedule"

#: 设置页穿梭框按此顺序展示；前端 `CARD_TIMEOUT_CATEGORIES` 与之保持一致。
CARD_TIMEOUT_CATEGORIES: tuple[str, ...] = (
    CARD_CATEGORY_FILE_EDIT,
    CARD_CATEGORY_SHELL,
    CARD_CATEGORY_SKILL_SCRIPT,
    CARD_CATEGORY_INSTALL,
    CARD_CATEGORY_MEMORY,
    CARD_CATEGORY_RULE_PROPOSAL,
    CARD_CATEGORY_BROWSER,
    CARD_CATEGORY_ASK_USER,
    CARD_CATEGORY_OTHER,
)

#: 不看用户设置、始终不限时的类别。
ALWAYS_UNTIMED_CARD_CATEGORIES: frozenset[str] = frozenset({CARD_CATEGORY_SCHEDULE})


def normalize_untimed_categories(values: object) -> list[str]:
    """只保留认识的类别，去重并按固定顺序排列；非列表一律视为空。"""
    if not isinstance(values, list | tuple | set | frozenset):
        return []
    wanted = {str(value) for value in values}
    return [category for category in CARD_TIMEOUT_CATEGORIES if category in wanted]


def is_untimed(category: str) -> bool:
    from app.config import config as app_config

    return category in ALWAYS_UNTIMED_CARD_CATEGORIES or category in set(app_config.untimed_card_categories or [])


@dataclass(eq=False)
class CardDeadline:
    """一张等待中卡片的截止时间；``deadline`` 为 None 表示不限时。"""

    category: str
    deadline: float | None
    changed: asyncio.Event = field(default_factory=asyncio.Event)

    @property
    def timeout_seconds(self) -> int:
        """下发给前端的倒计时秒数；0 表示不限时、不显示倒计时。"""
        if self.deadline is None:
            return 0
        return max(0, round(self.deadline - asyncio.get_running_loop().time()))


_live: set[CardDeadline] = set()


def start_deadline(category: str, timeout_seconds: float) -> CardDeadline:
    """按类别设置开始计时；不限时类别或非正秒数都不设截止时间。"""
    loop = asyncio.get_running_loop()
    untimed = is_untimed(category) or timeout_seconds <= 0
    deadline = CardDeadline(category, None if untimed else loop.time() + timeout_seconds)
    _live.add(deadline)
    return deadline


async def wait_answered(answered: asyncio.Event, deadline: CardDeadline) -> bool:
    """等到 ``answered`` 置位返回 True；截止时间先到返回 False。"""
    loop = asyncio.get_running_loop()
    try:
        while not answered.is_set():
            remaining = None if deadline.deadline is None else deadline.deadline - loop.time()
            if remaining is not None and remaining <= 0:
                return False
            deadline.changed.clear()
            waiters = {
                asyncio.ensure_future(answered.wait()),
                asyncio.ensure_future(deadline.changed.wait()),
            }
            try:
                await asyncio.wait(waiters, timeout=remaining, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for waiter in waiters:
                    waiter.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await waiter
        return True
    finally:
        finish_deadline(deadline)


def finish_deadline(deadline: CardDeadline) -> None:
    """卡片结束等待（作答、超时或发卡失败）后不再参与 [`release_untimed`]。"""
    _live.discard(deadline)


def resume_deadline(deadline: CardDeadline) -> None:
    """同一张卡被唤醒后接着等（见 `approval_recheck`）：截止时间不变，重新参与 [`release_untimed`]。"""
    _live.add(deadline)


def release_untimed(categories: list[str] | set[str] | tuple[str, ...]) -> int:
    """把这些类别里正在等待的卡片改为不限时；返回受影响的卡片数。"""
    wanted = set(categories)
    released = 0
    for deadline in list(_live):
        if deadline.category in wanted and deadline.deadline is not None:
            deadline.deadline = None
            deadline.changed.set()
            released += 1
    return released
