"""进程内「已发给 DAB 的最大 cache_epoch」账本，保证同一缓存会话的 epoch 单调不减。

Host 落库的 epoch 并不总是追得上已经发给 DAB 的那一格：提交降级（Host 超时 / 5xx）时请求照发，
Host 却还停在旧值；新一轮只读 Host 就会从旧值重新开始，撞上 DAB 早已登记的基线（409）。
这里按缓存会话 ID（主对话即 thread_id）记下本进程发出过的最大 epoch，轮次入口与 409 rebase
都拿它兜底。多个窗口共用同一个 sidecar 进程，因此也共用这一份账本。

只放在内存里：sidecar 重启后丢失，此时退回 Host 落库值，再由 DAB 409 携带的 next_free_epoch 纠正。
"""

from __future__ import annotations

import logging
from collections import OrderedDict
from typing import TYPE_CHECKING

from app.llm.proxy.cache_conflict import next_free_epoch_of

from .cache_boundary_constants import EPOCH_LEDGER_MAX_NAMESPACES, MAX_CACHE_CONFLICT_REBASES

if TYPE_CHECKING:
    from .cache_boundary import CacheDecision

logger = logging.getLogger(__name__)

_ledger: OrderedDict[str, int] = OrderedDict()


def note_epoch(namespace: str, epoch: int) -> None:
    """记下 *namespace* 用过（或得知已被占用）的 epoch；只增不减。"""
    if not namespace:
        return
    known = _ledger.pop(namespace, 0)
    _ledger[namespace] = max(known, int(epoch))
    while len(_ledger) > EPOCH_LEDGER_MAX_NAMESPACES:
        _ledger.popitem(last=False)


def known_epoch(namespace: str) -> int:
    """本进程为 *namespace* 发出过的最大 epoch；没有记录时为 0。"""
    return _ledger.get(namespace, 0) if namespace else 0


def reset_epoch_ledger() -> None:
    """清空账本；只给测试隔离用，生产路径不调用（账号切换会重启 sidecar）。"""
    _ledger.clear()


def rebase_target_epoch(local_epoch: int, *, next_free_epoch: int | None, known: int) -> int:
    """前缀冲突 409 之后要换到的 epoch。

    DAB 给了 next_free_epoch（该会话已登记的最大 epoch + 1）时取 ``max(本地 + 1, next_free_epoch)``；
    没给时退回 ``max(本地, 已知最大) + 1``。两种结果都严格大于本地值。
    """
    if next_free_epoch is not None:
        return max(local_epoch + 1, next_free_epoch)
    return max(local_epoch, known) + 1


def conflict_rebase_epoch(decision: CacheDecision, conflict: BaseException, *, attempt: int) -> int:
    """*decision* 被 DAB 前缀冲突 409 拒收后要换到的 epoch：读异常链里的 next_free_epoch 与本进程账本。"""
    next_free = next_free_epoch_of(conflict)
    local = decision.final_epoch
    target = rebase_target_epoch(local, next_free_epoch=next_free, known=known_epoch(decision.namespace))
    # 只记数字：异常文本里可能带着上游响应体。
    logger.warning(
        "DAB rejected the cache prefix, rebasing epoch %s -> %s next_free_epoch=%s attempt=%d/%d",
        local,
        target,
        next_free,
        attempt,
        MAX_CACHE_CONFLICT_REBASES,
    )
    return target
