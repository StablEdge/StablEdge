"""主对话 cache 边界提交降级后的记录：Host 应停留的 epoch 与本地已发给 DAB 的 epoch。

同一轮里提交降级（Host 超时 / 5xx）后，下一次提交凭这条记录确认 Host 落后并追赶，见
`cache_boundary_persist`。按 thread_id 记录、LRU 保留最近 ``UNPERSISTED_LINEAGE_MAX_THREADS`` 条。
"""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass

from .cache_boundary import CacheDecision
from .cache_boundary_constants import UNPERSISTED_LINEAGE_MAX_THREADS


@dataclass(frozen=True, slots=True)
class UnpersistedLineage:
    """提交降级时 Host 应停留的 epoch，与本地已发给 DAB 的 epoch。"""

    host_epoch: int
    final_epoch: int


# 账号切换会重启 sidecar，所以按 thread_id 记录不会跨账号复用。
_unpersisted: OrderedDict[str, UnpersistedLineage] = OrderedDict()


def forget_unpersisted(thread_id: str) -> None:
    """轮次开始、提交成功或追赶结束时清掉该对话的降级记录。"""
    _unpersisted.pop(thread_id, None)


def unpersisted_lineage(thread_id: str) -> UnpersistedLineage | None:
    return _unpersisted.get(thread_id)


def remember_unpersisted(thread_id: str, decision: CacheDecision, host_epoch: int | None) -> None:
    """记下这次降级；*host_epoch* 为 None 时沿用同一轮上一条记录的 Host 位置（没有则取 previous）。"""
    previous = _unpersisted.pop(thread_id, None)
    if host_epoch is None:
        host_epoch = previous.host_epoch if previous is not None else decision.previous_epoch
    _unpersisted[thread_id] = UnpersistedLineage(host_epoch=host_epoch, final_epoch=decision.final_epoch)
    while len(_unpersisted) > UNPERSISTED_LINEAGE_MAX_THREADS:
        _unpersisted.popitem(last=False)
