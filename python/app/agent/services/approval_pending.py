"""一张等待中的确认卡的状态：请求时定下的记账口径，加上作答 / 唤醒 / 复查放行三种落定标记。

由 `tool_permissions.ToolPermissionManager` 创建和提交，`approval_recheck` 在等待循环里读写唤醒标记；
本模块只放数据，不含策略。
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any

#: ``POST /tool-approval`` 作答时卡片已不在等待（只给前端，不给模型），另带下面三种原因之一。
APPROVAL_NOT_PENDING = "APPROVAL_NOT_PENDING"
ENDED_REASON_TIMEOUT = "timeout"
ENDED_REASON_STREAM_ENDED = "stream_ended"
ENDED_REASON_UNKNOWN = "unknown"


@dataclass
class PendingApproval:
    event: asyncio.Event = field(default_factory=asyncio.Event)
    approved: bool = False
    scope_key: str = ""
    #: 「本轮不再询问」的记账键；请求时定下，提交时照用（见 `request_approval`）。
    session_key: str = ""
    allow_session_wide: bool = True
    #: 该类别能否被「本轮全部允许」买断；由调用方按风险档声明。
    turn_wide_allowed: bool = False
    #: 确认卡上允许用户改的参数键（白名单见 `approval_edits`）；空集表示不收 edits。
    editable: frozenset[str] = frozenset()
    #: 确认卡所在的对话：子代理子图带 ``parent_thread_id``，卡片显示在父对话；其余同 ``scope_key``。
    owner_thread_id: str = ""
    #: 用户已在卡上作答（区别于 `nudge` 唤醒）。
    answered: bool = False
    #: 被 `nudge` 唤醒、等待方还没复查（见 `approval_recheck`）。
    nudged: bool = False
    #: 复查后无需再问人、按批准落定。
    released: bool = False
    #: 卡上的工具名与参数、出卡时间（epoch 秒）：只供 status 的 ``waiting_on.approval`` 明细，不参与裁决。
    tool_name: str = ""
    tool_input: dict[str, Any] = field(default_factory=dict)
    created_at: float = field(default_factory=time.time)
