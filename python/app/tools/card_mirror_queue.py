"""卡片镜像的发送队列（方案 §5.2、O3）：弹卡路径上只入队，不等宿主。

每个事件循环一条 FIFO 队列，由一个按需启动、排空即退出的消费者顺序发送，所以同一张卡的「弹出」
总排在「结算」之前，ask_user 镜像的「记表」也总排在「回写 / 作废」之前。入队时就取好身份字段
（`identity()`：对话 id 与本轮 id），消费者不依赖上下文变量。四种任务：

* ``ask``：ask_user 提问卡记表（`question_ask`），记下「卡片 id → 宿主记录 id」；
* ``card_answered``：卡上作答回写；网关失败时另起后台任务补写，不拖住队列；
* ``card_interrupted``：提问卡随本轮中止，按映射作废已写的记录（`question_resolve`）；
* ``card_mirror``：确认卡 / 特殊卡的只读镜像快照（`question_card_mirror`），失败重试一次。

镜像是旁路：网关失败、超时、缺方法、队列满都只记日志，绝不影响卡片本身。
"""

from __future__ import annotations

import asyncio
import logging
import weakref
from collections import OrderedDict, deque
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from app.tools.card_mirror_constants import (
    CARD_MIRROR_RETRY_MAX,
    CARD_MIRROR_SEND_TIMEOUT_SECONDS,
    MIRROR_QUEUE_CAP,
    MIRROR_RECORD_MAP_CAP,
    PROXY_CARD_MIRROR,
)
from app.tools.question_constants import (
    PROXY_ASK,
    PROXY_CARD_ANSWERED,
    PROXY_RESOLVE,
    QUESTION_CARD_ANSWERED_RETRY_DELAY_SECONDS,
    QUESTION_CARD_ANSWERED_RETRY_MAX,
    QUESTION_MIRROR_TIMEOUT_SECONDS,
    QUESTION_VOID_REASON_CARD_INTERRUPTED,
)
from app.tools.question_gateway import QuestionCallError, call_proxy, identity

logger = logging.getLogger(__name__)

Job = Callable[[], Awaitable[None]]

#: `_call` 的失败标记（网关异常 / 超时 / 缺方法），与宿主的业务拒绝（`ok: false`）区分开。
FAILED = object()


@dataclass
class _Lane:
    """一个事件循环上的队列、消费者、记录映射与后台补写任务（强引用，免得中途被回收）。"""

    jobs: deque[Job] = field(default_factory=deque)
    records: OrderedDict[str, str] = field(default_factory=OrderedDict)
    background: set[asyncio.Task[Any]] = field(default_factory=set)
    consumer: asyncio.Task[None] | None = None


_LANES: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, _Lane] = weakref.WeakKeyDictionary()


def _lane() -> _Lane | None:
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return None
    lane = _LANES.get(loop)
    if lane is None:
        lane = _LANES[loop] = _Lane()
    return lane


def snapshot_identity(*, with_turn: bool) -> dict[str, Any] | None:
    """入队时的身份字段；当前轮没有对话 id 时返回 ``None``（不镜像）。"""
    try:
        return identity(with_turn=with_turn)
    except QuestionCallError as error:
        logger.warning("card mirror skipped: %s", error.code)
        return None


async def _consume(lane: _Lane) -> None:
    while lane.jobs:
        job = lane.jobs.popleft()
        try:
            await job()
        except Exception:  # noqa: BLE001 -- 一项失败不能卡住后面的镜像
            logger.exception("card mirror job failed")


def _submit(job: Job) -> bool:
    """入队并按需启动消费者；不在事件循环里或队列满时丢弃。不 await，任何调用点都可以用。"""
    lane = _lane()
    if lane is None:
        logger.warning("card mirror dropped: no running event loop")
        return False
    if len(lane.jobs) >= MIRROR_QUEUE_CAP:
        logger.warning("card mirror queue full (%d); mirror dropped", MIRROR_QUEUE_CAP)
        return False
    lane.jobs.append(job)
    if lane.consumer is None or lane.consumer.done():
        lane.consumer = asyncio.get_running_loop().create_task(_consume(lane))
    return True


async def _call(method: str, payload: dict[str, Any], timeout: float) -> Any:
    try:
        return await asyncio.wait_for(call_proxy(method, payload), timeout)
    except (QuestionCallError, TimeoutError) as error:
        logger.warning("question mirror %s skipped: %s", method, type(error).__name__)
    except Exception:  # noqa: BLE001 -- 镜像是旁路，任何失败都不能影响卡片
        logger.exception("question mirror %s failed", method)
    return FAILED


def _rejected(method: str, result: Any) -> None:
    if isinstance(result, Mapping) and result.get("ok") is False:
        logger.warning("question mirror %s rejected: %s", method, (result.get("error") or {}).get("code"))


def _remember(lane: _Lane, card_id: str, record_id: str) -> None:
    lane.records[card_id] = record_id
    while len(lane.records) > MIRROR_RECORD_MAP_CAP:
        lane.records.popitem(last=False)


def enqueue_ask(card_id: str, payload: dict[str, Any]) -> bool:
    """ask_user 提问卡记表；*payload* 已带身份字段。宿主记下时把记录 id 记到本卡名下。"""
    lane = _lane()

    async def job() -> None:
        result = await _call(PROXY_ASK, payload, QUESTION_MIRROR_TIMEOUT_SECONDS)
        _rejected(PROXY_ASK, result)
        if lane is not None and isinstance(result, Mapping) and result.get("recorded") and result.get("id"):
            _remember(lane, card_id, str(result["id"]))

    return _submit(job)


async def _retry_answered(payload: dict[str, Any]) -> None:
    for _ in range(QUESTION_CARD_ANSWERED_RETRY_MAX):
        await asyncio.sleep(QUESTION_CARD_ANSWERED_RETRY_DELAY_SECONDS)
        if await _call(PROXY_CARD_ANSWERED, payload, QUESTION_MIRROR_TIMEOUT_SECONDS) is not FAILED:
            return
    logger.warning("question mirror card_answered gave up after %d retries", QUESTION_CARD_ANSWERED_RETRY_MAX)


def enqueue_answered(card_id: str, payload: dict[str, Any]) -> bool:
    """卡上作答回写；网关失败时在后台补写（宿主业务拒绝不补），队列不等补写。"""
    lane = _lane()

    async def job() -> None:
        if lane is not None:
            lane.records.pop(card_id, None)
        result = await _call(PROXY_CARD_ANSWERED, payload, QUESTION_MIRROR_TIMEOUT_SECONDS)
        if result is FAILED and lane is not None:
            task = asyncio.get_running_loop().create_task(_retry_answered(payload))
            lane.background.add(task)
            task.add_done_callback(lane.background.discard)

    return _submit(job)


def enqueue_interrupted(card_id: str, who: dict[str, Any]) -> bool:
    """提问卡随本轮中止：排在记表之后查映射，记下过才作废（原因 `card_interrupted`）。"""
    lane = _lane()

    async def job() -> None:
        record_id = lane.records.pop(card_id, "") if lane is not None else ""
        if record_id:
            request = {"id": record_id, "reason": QUESTION_VOID_REASON_CARD_INTERRUPTED, **who}
            _rejected(PROXY_RESOLVE, await _call(PROXY_RESOLVE, request, QUESTION_MIRROR_TIMEOUT_SECONDS))

    return _submit(job)


def enqueue_card(payload: dict[str, Any]) -> bool:
    """确认卡 / 特殊卡的镜像快照；网关失败重试一次，宿主取值拒绝不重试。"""

    async def job() -> None:
        for _ in range(1 + CARD_MIRROR_RETRY_MAX):
            result = await _call(PROXY_CARD_MIRROR, payload, CARD_MIRROR_SEND_TIMEOUT_SECONDS)
            if result is not FAILED:
                _rejected(PROXY_CARD_MIRROR, result)
                return

    return _submit(job)


async def drain() -> None:
    """等本事件循环的队列与后台补写都跑完（测试与关停用）。"""
    lane = _lane()
    while lane is not None and ((lane.consumer is not None and not lane.consumer.done()) or lane.background):
        if lane.consumer is not None and not lane.consumer.done():
            await lane.consumer
        if lane.background:
            await asyncio.gather(*list(lane.background))
