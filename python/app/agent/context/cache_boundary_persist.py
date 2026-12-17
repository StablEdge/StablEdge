"""主对话 cache 边界在 LLM 调用前的提交。

缓存边界只影响缓存命中：Host 暂时不可用（传输错误、超时、5xx）时本轮降级为未持久化
（`persisted_before_llm=False`，前端不采纳该 epoch），而不是让整轮失败。Host 落后于本进程已发给 DAB 的
epoch 时按 max(已存, 新值) 追赶（``catch_up``，Host 只前移不回退）：

- 同一轮里上一次提交降级：下一次提交先读 Host，确认还停在降级前那一格就直接从那一格提交，不先撞 409，
  也不限落差（降级后同轮又碰上结构边界时落差是 2），见 `_resume_epoch` / `_commit_from_host`。
- 普通提交被 409 后，降级记录或账本（`cache_epoch_ledger`）证明 Host 落后，见 `_catch_up`；Host 已存的
  epoch 优先取 409 错误体里的 ``stored_epoch``，旧 Host 没带才读 Host。读也失败（Host 堵到读路由超时）就
  不再等确认，直接带 ``catch_up`` 重提一次，见 `_catch_up_unconfirmed`。
- 追赶不成立或追赶仍被 409（Host 超前、被别的写者改过）：同样降级继续本轮，不改 Host，见 `_give_up_conflict`。
  请求照发，DAB 的前缀 409 + next_free_epoch 兜底，账本记下这次发出的 epoch，后续提交凭它追赶。
- 剩下的 Host 判请求无效（409 以外的 4xx）与回执对不上，抛 `CacheBoundaryPersistError`（带 code、可重试）。
"""

from __future__ import annotations

import logging
from http import HTTPStatus
from typing import Any, TypeGuard

import httpx

from app.llm.proxy.context import current_cache_metadata_capability, current_request_purpose
from app.security_proxy.constants import CACHE_BOUNDARY_COMMIT_TIMEOUT_SECONDS
from app.security_proxy.routes import _ROUTE_CACHE_BOUNDARY_COMMIT

from .cache_boundary import CacheDecision
from .cache_boundary_constants import (
    CACHE_BOUNDARY_PERSIST_NO_STATUS,
    CATCH_UP_PATH_AFTER_DEGRADE,
    CATCH_UP_PATH_LEDGER,
    CODE_CACHE_BOUNDARY_PERSIST_FAILED,
    DETAIL_CACHE_BOUNDARY_PERSIST_FAILED,
    HOST_STRICT_CAS_MAX_STEP,
    MIN_VALID_EPOCH,
)
from .cache_boundary_host_epoch import conflict_or_read_epoch, read_stored_epoch
from .cache_boundary_lineage import UnpersistedLineage, forget_unpersisted, remember_unpersisted, unpersisted_lineage
from .cache_epoch_ledger import known_epoch

logger = logging.getLogger(__name__)


class CacheBoundaryPersistError(RuntimeError):
    """预持久化既不能降级也补救不了：``code`` / ``retryable`` 由 error 帧带给前端，前端据此自动重试一次。"""

    code = CODE_CACHE_BOUNDARY_PERSIST_FAILED
    retryable = True

    def __init__(self, status_code: int) -> None:
        super().__init__(DETAIL_CACHE_BOUNDARY_PERSIST_FAILED)
        self.status_code = status_code


def _status_of(error: httpx.HTTPError) -> int:
    if isinstance(error, httpx.HTTPStatusError):
        return error.response.status_code
    return CACHE_BOUNDARY_PERSIST_NO_STATUS


def _is_conflict(error: httpx.HTTPError) -> TypeGuard[httpx.HTTPStatusError]:
    return isinstance(error, httpx.HTTPStatusError) and error.response.status_code == HTTPStatus.CONFLICT


def _is_unavailable(error: httpx.HTTPError) -> bool:
    """Host 暂时不可用：传输错误（含超时）或 5xx。409 / 4xx 是语义错误，不属于这一类。"""
    if isinstance(error, httpx.TransportError):
        return True
    return isinstance(error, httpx.HTTPStatusError) and error.response.status_code >= HTTPStatus.INTERNAL_SERVER_ERROR


def _degrade(thread_id: str, decision: CacheDecision, error: httpx.HTTPError, *, host_epoch: int | None = None) -> bool:
    status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None
    # 只记数字和异常类名：异常文本里带着 Host 响应体。
    logger.warning(
        "Cache boundary commit degraded thread=%s route=%s expected_epoch=%s final_epoch=%s "
        "error=%s status=%s timeout_s=%s",
        thread_id,
        _ROUTE_CACHE_BOUNDARY_COMMIT,
        decision.previous_epoch,
        decision.final_epoch,
        type(error).__name__,
        status,
        CACHE_BOUNDARY_COMMIT_TIMEOUT_SECONDS,
    )
    remember_unpersisted(thread_id, decision, host_epoch)
    return False


def _give_up_conflict(thread_id: str, decision: CacheDecision) -> bool:
    """Host 的 409 补救不了：本轮按未持久化继续，不记降级记录（Host 不在降级前那一格，记了会误导下一次追赶）。"""
    forget_unpersisted(thread_id)
    logger.warning(
        "Cache boundary commit conflict unresolved, continuing unpersisted thread=%s route=%s "
        "expected_epoch=%s final_epoch=%s",
        thread_id,
        _ROUTE_CACHE_BOUNDARY_COMMIT,
        decision.previous_epoch,
        decision.final_epoch,
    )
    return False


async def _commit(
    proxy: Any, thread_id: str, decision: CacheDecision, *, expected_epoch: int, catch_up: bool = False
) -> dict[str, Any]:
    # catch_up 只在需要时才带：正常路径的提交体与以前逐字节一致。
    extra: dict[str, bool] = {"catch_up": True} if catch_up else {}
    return await proxy.commit_cache_boundary(
        thread_id=thread_id,
        expected_epoch=expected_epoch,
        final_epoch=decision.final_epoch,
        snapshot=decision.cache_snapshot.to_dict(),
        **extra,
    )


def _catch_up_target(thread_id: str, decision: CacheDecision) -> UnpersistedLineage | None:
    """本次决策接在同一轮降级的那一格之后（previous == lineage.final）且领先 Host 时返回降级记录。

    不限落差：降级后同轮又碰上结构边界时 final = lineage.final + 1，相对 Host 已经落后 2 格。单调性由
    Host 的 ``catch_up``（max 前移、只增不减）保证；final 不超过 Host 时没有可追的，走普通 CAS。
    """
    lineage = unpersisted_lineage(thread_id)
    if lineage is None or decision.previous_epoch != lineage.final_epoch or decision.final_epoch <= lineage.host_epoch:
        return None
    return lineage


def _log_catch_up(thread_id: str, decision: CacheDecision, stored: int | None, *, expected: int, path: str) -> None:
    """*stored* 为 None 表示没读到 Host（未确认追赶），日志里 host_epoch / gap 记 None。"""
    logger.warning(
        "Cache boundary commit catching up thread=%s path=%s host_epoch=%s expected_epoch=%s final_epoch=%s gap=%s",
        thread_id,
        path,
        stored,
        expected,
        decision.final_epoch,
        None if stored is None else decision.final_epoch - stored,
    )


async def _resume_epoch(proxy: Any, thread_id: str, lineage: UnpersistedLineage | None) -> int | None:
    """同一轮降级后的下一次提交先读一次 Host：仍停在降级前那一格（lineage.host_epoch）就返回它，直接从
    这一格提交，不再先按 previous 撞一次 409。

    没有降级记录、读失败、或 Host 已不在那一格（降级那次其实落了库、别的写者推进过）返回 None，调用方走普通 CAS：
    落了库的照常成功，Host 超前的拿到 Host 自己的 409。
    """
    if lineage is None:
        return None
    stored = await read_stored_epoch(proxy, thread_id)
    return stored if stored == lineage.host_epoch else None


def _needs_monotonic_commit(decision: CacheDecision, stored: int) -> bool:
    """从 Host 已存的 *stored* 提交到 final 是否超出严格 CAS 的步长，只能靠 ``catch_up`` 的 max 前移。"""
    return decision.final_epoch - stored > HOST_STRICT_CAS_MAX_STEP


async def _commit_from_host(
    proxy: Any, thread_id: str, decision: CacheDecision, stored: int, *, catch_up: bool
) -> dict[str, Any]:
    """从已确认的 Host epoch *stored* 提交：落差在严格 CAS 步长内（常见的一格）走严格 CAS，提交体与以前一致；
    超过（降级后同轮又碰上结构边界）或调用方要求 *catch_up* 时带 ``catch_up``，由 Host 按 max 前移。"""
    _log_catch_up(thread_id, decision, stored, expected=stored, path=CATCH_UP_PATH_AFTER_DEGRADE)
    monotonic = catch_up or _needs_monotonic_commit(decision, stored)
    return await _commit(proxy, thread_id, decision, expected_epoch=stored, catch_up=monotonic)


async def _catch_up_unconfirmed(
    proxy: Any, thread_id: str, decision: CacheDecision, lineage: UnpersistedLineage | None
) -> dict[str, Any]:
    """409 后读 Host 也失败，但已有证据证明 Host 落后：不等确认，直接带 ``catch_up`` 重提一次。

    Host 的 ``catch_up`` 只按 max 前移：Host 其实超前或同 epoch 快照不同时它自己回 409，不会把 epoch 往回写。
    expected 取降级前 Host 应在的那一格（没有降级记录时取 previous），只用于 Host 的入参校验。
    """
    expected = lineage.host_epoch if lineage is not None else decision.previous_epoch
    path = CATCH_UP_PATH_AFTER_DEGRADE if lineage is not None else CATCH_UP_PATH_LEDGER
    _log_catch_up(thread_id, decision, None, expected=expected, path=path)
    return await _commit(proxy, thread_id, decision, expected_epoch=expected, catch_up=True)


async def _catch_up(
    proxy: Any,
    thread_id: str,
    decision: CacheDecision,
    conflict: httpx.HTTPStatusError,
    *,
    sent_before: int,
    lineage: UnpersistedLineage | None,
) -> dict[str, Any]:
    """本次按 expected 提交被 Host 409 后，弄清 Host 实际停在哪再决定要不要重试一次。优先用 409 错误体里的
    ``stored_epoch``，旧 Host 没带时才读一次 Host（不解析 409 文案），见 `cache_boundary_host_epoch`：

    - Host 落后于本次的 expected，且 expected 本身已经发给过 DAB（*sent_before* 是提交前账本里的最大值）：
      Host 漏写了已发出的 epoch，按 ``catch_up`` 让 Host 取 max(已存, 新值) 前移。不补这一步，下一轮只读 Host
      就会从旧值重新开始。
    - 同一轮降级后提交前那次读失败（*lineage* 只在 `_resume_epoch` 没能确认时传入）：这次读到 Host 仍在降级前那一格，
      就从那一格提交（不限落差）。
    - 上面两条有证据、但这次读也失败：见 `_catch_up_unconfirmed`。
    - Host 超过本次 expected（别的窗口推进过）或两条都不成立：按原错误抛出，由调用方降级。
    """
    forget_unpersisted(thread_id)
    host_lags = sent_before >= decision.previous_epoch
    if lineage is None and not host_lags:
        raise conflict
    stored = await conflict_or_read_epoch(proxy, thread_id, conflict)
    if stored < MIN_VALID_EPOCH:
        return await _catch_up_unconfirmed(proxy, thread_id, decision, lineage)
    if lineage is not None and stored == lineage.host_epoch:
        return await _commit_from_host(proxy, thread_id, decision, stored, catch_up=False)
    if not host_lags or stored >= decision.previous_epoch:
        raise conflict
    _log_catch_up(thread_id, decision, stored, expected=decision.previous_epoch, path=CATCH_UP_PATH_LEDGER)
    return await _commit(proxy, thread_id, decision, expected_epoch=decision.previous_epoch, catch_up=True)


async def persist_main_cache_decision(
    decision: CacheDecision,
    *,
    thread_id: str,
    catch_up: bool = False,
) -> bool:
    """在发给 DAB 之前同步提交主对话的权威 epoch / 快照；返回是否已持久化。

    *catch_up*：409 rebase 跳到 DAB 给的 next_free_epoch 时可能一次前进多格，让 Host 按 max(已存, 新值)
    写入（仍拒绝把 epoch 往回写）。直接在单测里调用图时没有设置请求级 cache capability，因此不做
    Host IO；真实的 `/message` 与 `/stream` 请求总会按协商结果设置它。
    """
    if not current_cache_metadata_capability.get():
        return False
    if current_request_purpose.get() is not None:
        return False
    if not thread_id:
        raise RuntimeError("Cannot persist cache boundary without thread_id")
    from app.config import config
    from app.security_proxy import RustSecurityProxy

    proxy = RustSecurityProxy(config.rust_security_url)
    sent_before = known_epoch(thread_id)
    lineage = _catch_up_target(thread_id, decision)
    resume_from = await _resume_epoch(proxy, thread_id, lineage)
    conflict: httpx.HTTPStatusError | None = None
    try:
        if resume_from is not None:
            response = await _commit_from_host(proxy, thread_id, decision, resume_from, catch_up=catch_up)
        else:
            response = await _commit(
                proxy, thread_id, decision, expected_epoch=decision.previous_epoch, catch_up=catch_up
            )
    except httpx.HTTPError as error:
        if _is_unavailable(error):
            return _degrade(thread_id, decision, error)
        if not _is_conflict(error):
            raise CacheBoundaryPersistError(_status_of(error)) from error
        conflict = error
    if conflict is not None:
        try:
            response = await _catch_up(
                proxy,
                thread_id,
                decision,
                conflict,
                sent_before=sent_before,
                lineage=lineage if resume_from is None else None,
            )
        except httpx.HTTPError as error:
            if _is_conflict(error):
                return _give_up_conflict(thread_id, decision)
            if not _is_unavailable(error):
                raise CacheBoundaryPersistError(_status_of(error)) from error
            return _degrade(thread_id, decision, error, host_epoch=lineage.host_epoch if lineage else None)
    # 回执对不上说明 Host 与本进程对这一格的认知不一致，照发会让前端采纳一个 Host 没认的 epoch。
    if not response.get("persisted") or int(response.get("cache_epoch") or 0) != decision.final_epoch:
        raise CacheBoundaryPersistError(CACHE_BOUNDARY_PERSIST_NO_STATUS)
    forget_unpersisted(thread_id)
    return True
