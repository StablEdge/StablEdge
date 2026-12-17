"""等用户作答的提问卡登记表：``ask_user`` 出卡时登记，作答、超时或中止后撤掉。

从 ``ask_user_tool`` 拆出（0.4.6），``ask_user_tool`` 仍以 ``_pending`` / ``_PendingQuestion`` 的旧名引用；
``conversation status`` 的运行态（``thread_runtime_state``）只读这里。本模块只放数据，不含策略。
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any


@dataclass
class PendingQuestion:
    event: asyncio.Event = field(default_factory=asyncio.Event)
    answer: str = ""
    questions: list[dict[str, Any]] = field(default_factory=list)
    #: 卡片所在的对话。子代理子图不改 ``current_thread_id``，记到的就是父对话。
    thread_id: str = ""
    #: 出卡时间（epoch 秒），即 status 的 ``waiting_on.ask_user[].since``。
    created_at: float = field(default_factory=time.time)


#: question_id → 等待中的提问卡。
PENDING: dict[str, PendingQuestion] = {}


def pending_cards(thread_id: str) -> list[PendingQuestion]:
    """该对话里还在等用户作答的提问卡，按出卡先后（只读快照，不阻塞）。"""
    return [entry for entry in list(PENDING.values()) if entry.thread_id == thread_id]


def pending_questions(thread_id: str) -> int:
    """该对话里还在等用户作答的提问卡数（只读快照，不阻塞）。"""
    return len(pending_cards(thread_id))
