"""长期记忆确认卡合卡（Q-286）：多个对话同时提出同一条记忆时，批一次全组生效。

所有对话都在同一个 sidecar 进程里，合卡只在 `ToolPermissionManager` 的内存里做，不落盘。

- **分组键** [`MemoryGroupKey`]：由 `memory_card_precheck` 算好放在卡片私有字段
  ``MEMORY_GROUP_CARD_FIELD`` 里，这里取走后再下发卡片。append 用宿主 ``/duplicate`` 返回的
  ``norm_hash`` 加工作区，只合**完全相同**的内容；update / forget 只合参数完全相同的调用。
- **成员**：每个成员照常在自己的对话里弹卡、按自己的截止时间计时，事件多 ``group_id`` /
  ``group_size`` / ``group_leader``。只有领头成员开待决面板镜像卡；领头超时或流中断离开时，
  下一个成员接任并开自己的镜像卡，所以镜像卡始终只有一张。
- **作答**：用户在任何一个成员的卡上作答，结论写给组里所有还在等的成员（[`targets`]）。
  各成员醒来后照旧用自己的调用身份生成审批证明，宿主校验不变；后写的成员在宿主写入队列里
  判重，回执为「已有相同的记忆」。
- **人数变化、接任**都要在成员自己的协程里处理（镜像卡与事件依赖该协程的上下文）：这里只
  标记并唤醒（同 `nudge`），成员在等待循环的复查钩子里下发 ``tool_permission_group``。
- 卡片已不在等待时作答：组还在就按组处理；组也不在了，由 [`ended_reason`] 给出原因。
"""

from __future__ import annotations

import hashlib
import itertools
import logging
from collections import OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_TOOL_PERMISSION_GROUP, CUSTOM_EVENT_TOOL_PERMISSION_SETTLED
from app.agent.services.approval_pending import (
    ENDED_REASON_STREAM_ENDED,
    ENDED_REASON_TIMEOUT,
    ENDED_REASON_UNKNOWN,
    PendingApproval,
)
from app.agent.services.approval_recheck import Recheck
from app.primitives.config import RunnableConfig
from app.tools.card_mirror import CardMirror
from app.tools.memory_constants import MEMORY_GROUP_CARD_FIELD

logger = logging.getLogger(__name__)

MEMORY_TOOL_NAME = "memory"
GROUP_ID_PREFIX = "mg-"
GROUP_ID_HEX_CHARS = 12
#: 记住最近这么多张已离开等待的卡的原因，供作答迟到时回给前端。
ENDED_REASONS_KEPT = 512
_KEY_FIELDS = ("action", "scope", "workspace_uuid", "kind", "content_key")
_serial = itertools.count(1)


@dataclass(frozen=True, slots=True)
class MemoryGroupKey:
    action: str
    scope: str
    workspace_uuid: str
    kind: str
    content_key: str

    @classmethod
    def from_card(cls, raw: object) -> MemoryGroupKey | None:
        if not isinstance(raw, Mapping):
            return None
        values = {name: str(raw.get(name) or "") for name in _KEY_FIELDS}
        return cls(**values) if values["action"] and values["content_key"] else None

    def new_group_id(self) -> str:
        material = "\n".join([*(getattr(self, name) for name in _KEY_FIELDS), str(next(_serial))])
        return GROUP_ID_PREFIX + hashlib.sha256(material.encode()).hexdigest()[:GROUP_ID_HEX_CHARS]


@dataclass(eq=False)
class MemoryProposalGroup:
    group_id: str
    key: MemoryGroupKey
    #: 还在等的成员，按加入顺序；第一个是领头。
    members: dict[str, ApprovalSeat] = field(default_factory=dict)
    #: 加入过的全部 approval_id（含已离开的），组解散前作答都按组处理。
    joined: set[str] = field(default_factory=set)
    decided: bool = False

    @property
    def leader_id(self) -> str:
        return next(iter(self.members), "")


class ApprovalSeat:
    """一张确认卡在等待期间的座位：不合卡的调用也有一个（``group`` 为 None），只负责镜像卡与离开原因。"""

    def __init__(
        self,
        approval_id: str,
        pending: PendingApproval,
        tool_input: Any,
        config: RunnableConfig,
        group: MemoryProposalGroup | None = None,
    ) -> None:
        self.approval_id = approval_id
        self.pending = pending
        self.tool_input = tool_input
        self.config = config
        self.group = group
        self.refresh = False
        self.aborted = False
        self._opener: Callable[[], CardMirror] | None = None
        self._mirror = CardMirror()
        self._mirror_opened = False

    @property
    def is_leader(self) -> bool:
        return self.group is None or self.group.leader_id == self.approval_id

    def event_fields(self) -> dict[str, Any]:
        if self.group is None:
            return {}
        return {
            "group_id": self.group.group_id,
            "group_size": len(self.group.members),
            "group_leader": self.is_leader,
        }

    def open_mirror(self, opener: Callable[[], CardMirror]) -> None:
        """领头（或不合卡）的成员当场开镜像卡；跟随成员等接任时再开。"""
        self._opener = opener
        if self.is_leader:
            self._open()

    def _open(self) -> None:
        if not self._mirror_opened and self._opener is not None:
            self._mirror_opened = True
            self._mirror = self._opener()

    def recheck(self, inner: Recheck | None) -> Recheck | None:
        """合卡成员的复查钩子：先处理人数变化 / 接任，再跑调用方自己的复查。"""
        if self.group is None:
            return inner

        async def run() -> bool:
            if self.refresh:
                self.refresh = False
                await self._announce_group()
            return await inner() if inner is not None else False

        return run

    async def _announce_group(self) -> None:
        if self.is_leader:
            self._open()
        payload = {"approval_id": self.approval_id, **self.event_fields()}
        try:
            await dispatch(CUSTOM_EVENT_TOOL_PERMISSION_GROUP, payload, strict=True)
        except Exception:  # noqa: BLE001 -- 人数提示失败不影响审批
            logger.exception("tool_permission_group dispatch failed for %s", self.approval_id)

    def abort(self, error: BaseException) -> None:
        self.aborted = True
        self._mirror.abort(error)

    async def settle(self, outcome: Any) -> Any:
        """结算镜像卡并原样返回 *outcome*；合过卡的成员另发 ``tool_permission_settled`` 收起别处的卡。"""
        if self.group is not None and len(self.group.joined) > 1:
            payload = {"approval_id": self.approval_id, "group_id": self.group.group_id, "outcome": str(outcome)}
            try:
                await dispatch(CUSTOM_EVENT_TOOL_PERMISSION_SETTLED, payload, strict=True)
            except Exception:  # noqa: BLE001
                logger.exception("tool_permission_settled dispatch failed for %s", self.approval_id)
        return self._mirror.settle(outcome)


class MemoryProposalGroups:
    def __init__(self) -> None:
        self._open: dict[MemoryGroupKey, MemoryProposalGroup] = {}
        self._group_of: dict[str, MemoryProposalGroup] = {}
        self._ended: OrderedDict[str, str] = OrderedDict()

    def clear(self) -> None:
        self._open.clear()
        self._group_of.clear()
        self._ended.clear()

    def join(
        self,
        approval_id: str,
        pending: PendingApproval,
        tool_name: str,
        tool_input: Any,
        config: RunnableConfig,
    ) -> ApprovalSeat:
        """为这张卡占座：取走卡片上的分组键（不下发），能合就加入还在等的同键组。"""
        self._ended.pop(approval_id, None)
        if (
            tool_name != MEMORY_TOOL_NAME
            or not isinstance(tool_input, dict)
            or MEMORY_GROUP_CARD_FIELD not in tool_input
        ):
            return ApprovalSeat(approval_id, pending, tool_input, config)
        card = {name: value for name, value in tool_input.items() if name != MEMORY_GROUP_CARD_FIELD}
        key = MemoryGroupKey.from_card(tool_input[MEMORY_GROUP_CARD_FIELD])
        if key is None:
            return ApprovalSeat(approval_id, pending, card, config)
        group = self._open.get(key)
        if group is None or group.decided or not group.members:
            group = MemoryProposalGroup(group_id=key.new_group_id(), key=key)
            self._open[key] = group
        seat = ApprovalSeat(approval_id, pending, card, config, group)
        group.members[approval_id] = seat
        group.joined.add(approval_id)
        self._group_of[approval_id] = group
        if len(group.members) > 1:
            logger.info(
                "memory approval %s joined group %s (%d waiting)", approval_id, group.group_id, len(group.members)
            )
        self._wake(group, skip=approval_id)
        return seat

    def leave(self, seat: ApprovalSeat) -> None:
        """卡片离开等待（作答、超时、流中断都走这里）；没作答就记下原因。"""
        if not seat.pending.answered and not seat.pending.released:
            self._remember(seat.approval_id, ENDED_REASON_STREAM_ENDED if seat.aborted else ENDED_REASON_TIMEOUT)
        group = seat.group
        if group is None:
            return
        group.members.pop(seat.approval_id, None)
        if group.members:
            self._wake(group)
            return
        if self._open.get(group.key) is group:
            del self._open[group.key]
        for member_id in group.joined:
            if self._group_of.get(member_id) is group:
                del self._group_of[member_id]

    def targets(self, approval_id: str, pending: Mapping[str, PendingApproval]) -> list[tuple[str, PendingApproval]]:
        """作答要写给谁：卡片所在的组还在等就是全组（含作答的卡已离开的情况），否则只是它自己。"""
        group = self._group_of.get(approval_id)
        if group is not None and group.members and not group.decided:
            group.decided = True
            return [(seat.approval_id, seat.pending) for seat in group.members.values()]
        own = pending.get(approval_id)
        return [(approval_id, own)] if own is not None else []

    def ended_reason(self, approval_id: str) -> str:
        return self._ended.get(approval_id, ENDED_REASON_UNKNOWN)

    def _remember(self, approval_id: str, reason: str) -> None:
        self._ended[approval_id] = reason
        self._ended.move_to_end(approval_id)
        while len(self._ended) > ENDED_REASONS_KEPT:
            self._ended.popitem(last=False)

    @staticmethod
    def _wake(group: MemoryProposalGroup, skip: str = "") -> None:
        """人数变了：叫醒其余还在等的成员去更新提示（领头离开时下一个成员借此接任）。"""
        if group.decided:
            return
        for seat in group.members.values():
            if seat.approval_id != skip and not seat.pending.answered:
                seat.refresh = True
                seat.pending.nudged = True
                seat.pending.event.set()
