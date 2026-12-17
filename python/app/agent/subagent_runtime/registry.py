"""运行中与空闲子代理的进程内登记（方案 §2.2、§2.3、§2.5）。

- 运行中：按 ``(父对话, worker_id)`` 登记收件箱、待回答的提问和外发 ``worker_state`` 的回调；
  run 结束即注销（结束后到达的插话返回 ``not_running``）。
- 空闲：可续用的子代理交付后按 ``(父对话, 实例线程)`` 留一份续跑模板，供主 Agent 的 ``message``
  与用户在子代理标签页里续聊；2 小时没人续用就丢弃。
- 预留：续跑已取走、还没开跑，或 run 已注销、还没挂回空闲的实例。这段空窗里实例既不在运行中也不在
  空闲里，靠预留保住 worker_id → 实例的映射，并让并发的续聊拿到 ``not_idle``。
- 内存是主路径；空闲实例另由 ``idle_store`` 落库，重启后按需重建再经 :func:`adopt` 挂回（方案 5e）。
  空闲实例由后台定时清扫回收，不只在访问时顺带。

不导入 ``app.agent.team``。模板是 ``delegate_run.SubagentRun``，这里只当不透明对象保存。
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from app.agent.subagent_runtime.constants import (
    IDLE_INSTANCE_SWEEP_SECONDS,
    IDLE_INSTANCE_TTL_SECONDS,
    PHASE_RUNNING,
)
from app.agent.subagent_runtime.report_tool import pop_report_draft
from app.runtime.detached_context import spawn_detached

logger = logging.getLogger(__name__)

#: 外发一帧 ``worker_state``：``(phase, 附加字段)``。
EmitState = Callable[[str, dict[str, Any]], Awaitable[None]]
#: 实例被回收时的回调（如丢弃浏览器 scope）；本包不导入 tools，由调用方注入。
ForgetHook = Callable[["IdleInstance"], None]


@dataclass(frozen=True)
class Steer:
    """收件箱里的一条插话。``source`` 取 Definition 的 ``from`` 值（main / user）。"""

    text: str
    source: str
    #: ``ask_main`` 超时后才到的回答，改作插话送达。
    late_answer: bool = False


@dataclass
class PendingAsk:
    """子代理正在等主 Agent 回答的一个问题。"""

    question_id: str
    question: str
    options: list[str]
    event: asyncio.Event = field(default_factory=asyncio.Event)
    answer: str = ""
    asked_at: float = field(default_factory=time.time)
    #: 等到什么时候（epoch 秒）；0 表示按默认时限。主 Agent 可用 ``reply(hold=true)`` 延长（有上限）。
    deadline: float = 0.0
    #: 等待已结束（已答或超时）：之后的 reply 不再写进这个问题。
    closed: bool = False


@dataclass
class LiveRun:
    """一次正在运行的子代理 run。"""

    parent_thread_id: str
    worker_id: str
    instance_thread_id: str
    name: str
    title: str
    steerable: bool
    dialog: bool
    emit_state: EmitState
    phase: str = PHASE_RUNNING
    steers: list[Steer] = field(default_factory=list)
    question: PendingAsk | None = None
    asks: int = 0
    #: 上一个已结束的提问及它是否超时：只有超时的问题，迟到的回答才改作插话。
    last_ask: PendingAsk | None = None
    last_ask_timed_out: bool = False


@dataclass
class IdleInstance:
    """交付后保留、可以续聊的子代理实例。"""

    parent_thread_id: str
    instance_thread_id: str
    worker_id: str
    name: str
    title: str
    dialog: bool
    interactive: bool
    template: Any
    idle_since: float = field(default_factory=time.time)


_live: dict[tuple[str, str], LiveRun] = {}
_idle: dict[tuple[str, str], IdleInstance] = {}
#: worker_id → 实例线程：主 Agent 用任意一轮的 worker_id 追问时据此找到实例。
_worker_instance: dict[tuple[str, str], str] = {}
#: 预留中的 ``(父对话, 实例线程)``（见模块说明）。
_reserved: set[tuple[str, str]] = set()
_forget_hooks: list[ForgetHook] = []
_sweeper: asyncio.Task | None = None


def add_forget_hook(hook: ForgetHook) -> None:
    if hook not in _forget_hooks:
        _forget_hooks.append(hook)


def open_run(run: LiveRun) -> None:
    _live[(run.parent_thread_id, run.worker_id)] = run
    _worker_instance[(run.parent_thread_id, run.worker_id)] = run.instance_thread_id


def close_run(parent_thread_id: str, worker_id: str, *, reserve: bool = False) -> LiveRun | None:
    """注销运行中的 run，返回它（含没来得及送达的插话）。``reserve`` 时实例转入预留等挂回。"""
    live = _live.pop((parent_thread_id, worker_id), None)
    if live is not None and reserve:
        _reserved.add((parent_thread_id, live.instance_thread_id))
    return live


def _busy(parent_thread_id: str, instance_thread_id: str) -> bool:
    key = (parent_thread_id, instance_thread_id)
    return key in _reserved or any(
        run.parent_thread_id == parent_thread_id and run.instance_thread_id == instance_thread_id
        for run in _live.values()
    )


def _drop_mappings(parent_thread_id: str, instance_thread_id: str) -> None:
    """实例既不在跑、也没有空闲或预留时，清掉它所有轮次的 worker_id 映射。"""
    if (parent_thread_id, instance_thread_id) in _idle or _busy(parent_thread_id, instance_thread_id):
        return
    for key, instance in list(_worker_instance.items()):
        if key[0] == parent_thread_id and instance == instance_thread_id:
            _worker_instance.pop(key, None)


def settle(parent_thread_id: str, instance_thread_id: str) -> bool:
    """run 彻底收尾：解除预留，返回实例是否已挂回空闲；没挂回就清掉它的映射。"""
    _reserved.discard((parent_thread_id, instance_thread_id))
    _drop_mappings(parent_thread_id, instance_thread_id)
    return (parent_thread_id, instance_thread_id) in _idle


def reserved(parent_thread_id: str, key: str) -> bool:
    """按 worker_id 或实例线程查实例是否处在预留空窗。"""
    return (parent_thread_id, _instance_of(parent_thread_id, key)) in _reserved


def live_run(parent_thread_id: str, worker_id: str) -> LiveRun | None:
    return _live.get((parent_thread_id, worker_id))


def resolve_live(parent_thread_id: str, key: str) -> LiveRun | None:
    """按 worker_id 或实例线程找运行中的 run；同一实例同时只会有一个 run 在跑。"""
    run = _live.get((parent_thread_id, key))
    if run is not None:
        return run
    instance = _worker_instance.get((parent_thread_id, key), key)
    for candidate in _live.values():
        if candidate.parent_thread_id == parent_thread_id and candidate.instance_thread_id == instance:
            return candidate
    return None


def _forget(idle: IdleInstance | None) -> None:
    """实例不再续用：丢掉为续跑留着的报告账本（磁盘上的报告不动），并通知回收钩子。"""
    if idle is None:
        return
    report_id = str(getattr(idle.template, "report_key", "") or "")
    if report_id:
        pop_report_draft(idle.parent_thread_id, report_id)
    _drop_mappings(idle.parent_thread_id, idle.instance_thread_id)
    for hook in _forget_hooks:
        try:
            hook(idle)
        except Exception:
            logger.exception("subagent forget hook failed")


def _prune(now: float | None = None) -> None:
    cutoff = (now if now is not None else time.time()) - IDLE_INSTANCE_TTL_SECONDS
    for key, idle in list(_idle.items()):
        if idle.idle_since < cutoff:
            _forget(_idle.pop(key, None))


async def _sweep() -> None:
    while _idle:
        await asyncio.sleep(IDLE_INSTANCE_SWEEP_SECONDS)
        _prune()


def _ensure_sweeper() -> None:
    global _sweeper
    if _sweeper is not None and not _sweeper.done():
        return
    try:
        # 清扫可能一直跑下去，不能拖着启动它的那一轮的回调与图状态。
        _sweeper = spawn_detached(_sweep())
    except RuntimeError:
        _sweeper = None


def park(idle: IdleInstance) -> None:
    """交付后保留实例（解除预留）；同一实例再次交付时覆盖成最新一轮的模板。"""
    key = (idle.parent_thread_id, idle.instance_thread_id)
    _idle[key] = idle
    _reserved.discard(key)
    _worker_instance[(idle.parent_thread_id, idle.worker_id)] = idle.instance_thread_id
    _prune()
    _ensure_sweeper()


def adopt(idle: IdleInstance, worker_ids: list[str]) -> None:
    """从库里重建的空闲实例挂回内存，并恢复它各轮 worker_id 的映射。"""
    for worker_id in worker_ids:
        _worker_instance[(idle.parent_thread_id, worker_id)] = idle.instance_thread_id
    park(idle)


def worker_ids_of(parent_thread_id: str, instance_thread_id: str) -> list[str]:
    """实例各轮的 worker_id（落库时一起存，重启后用任一轮的编号追问都找得到）。"""
    return [
        worker
        for (parent, worker), instance in _worker_instance.items()
        if parent == parent_thread_id and instance == instance_thread_id
    ]


def _instance_of(parent_thread_id: str, key: str) -> str:
    if (parent_thread_id, key) in _idle:
        return key
    return _worker_instance.get((parent_thread_id, key), key)


def find_idle(parent_thread_id: str, key: str) -> IdleInstance | None:
    """按 worker_id 或实例线程查空闲实例（不取走）。"""
    _prune()
    return _idle.get((parent_thread_id, _instance_of(parent_thread_id, key)))


def take_idle(parent_thread_id: str, key: str) -> IdleInstance | None:
    """取走空闲实例准备续跑（转入预留）；两路同时续跑时只有一路拿得到。"""
    _prune()
    idle = _idle.pop((parent_thread_id, _instance_of(parent_thread_id, key)), None)
    if idle is not None:
        _reserved.add((parent_thread_id, idle.instance_thread_id))
    return idle


def drop_instance(parent_thread_id: str, instance_thread_id: str) -> None:
    _forget(_idle.pop((parent_thread_id, instance_thread_id), None))
    _prune()


def reset_for_tests() -> None:
    global _sweeper
    _live.clear()
    _idle.clear()
    _worker_instance.clear()
    _reserved.clear()
    if _sweeper is not None:
        _sweeper.cancel()
        _sweeper = None
