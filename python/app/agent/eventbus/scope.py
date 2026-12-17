"""当前总线、run 栈与 ``emit``（阶段2 对齐稿 §4.2、§4.3）。

ContextVar：

- ``_target``：事件出口。根 run 由驱动方 ``use_bus``；子代理 / 团队成员换成子总线；detached scope 换成
  它的回调；``detach_context`` 清空（后台任务发的事件不进已关闭的主流）。
- ``_stack``：阶段2 自己压的 scope（子代理、成员、fork、工具）。图和节点两层不压栈，由执行器的
  ``current_node_frame`` 现算：每层记下压栈时所在的节点帧，拼出从根到当前的完整栈。
- ``_hidden``：块内模型调用是「隐藏 run」（后台压缩摘要，对齐稿 F5）。
- ``_continuation``：块内模型调用是写到输出上限后的续写（P-040c），不压 scope 帧。

``asyncio.create_task`` 默认复制 context，所以节点 task、并发工具 task、子图 task 都自动继承。
``emit`` / ``deliver`` 从不抛异常：可观测事件失败不能影响主流程（同现有 ``emit_custom_event``）。
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Final

from app.agent.eventbus.bus import CallbackTarget, EventTarget
from app.agent.eventbus.constants import NODE_NONE, SCOPE_GRAPH, SCOPE_NODE, STEP_NONE
from app.agent.eventbus.events import BusEvent, Scope
from app.agent.eventbus.run_context import current_run_context
from app.agent.runtime.node_frame import NodeFrame, current_node_frame

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class _Entry:
    scope: Scope
    anchor: NodeFrame | None
    tool_call_id: str


@dataclass(frozen=True, slots=True)
class Position:
    """事件发出点：从根到当前的 scope 栈，以及当前节点（detached 根之外的节点帧不算）。"""

    scopes: tuple[Scope, ...]
    frame: NodeFrame | None
    tool_call_id: str

    @property
    def node(self) -> str:
        return self.frame.node if self.frame is not None else NODE_NONE

    @property
    def step(self) -> int:
        return self.frame.step if self.frame is not None else STEP_NONE


_target: ContextVar[EventTarget | None] = ContextVar("se_eventbus_target", default=None)
_stack: ContextVar[tuple[_Entry, ...]] = ContextVar("se_eventbus_stack", default=())
_hidden: ContextVar[bool] = ContextVar("se_eventbus_hidden", default=False)
_continuation: ContextVar[bool] = ContextVar("se_eventbus_continuation", default=False)

_NO_TOOL_CALL: Final = ""


def new_run_id() -> str:
    return str(uuid.uuid4())


def current_target() -> EventTarget | None:
    return _target.get()


def has_target() -> bool:
    """当前有没有活着的事件出口。"""
    target = _target.get()
    return target is not None and not target.closed


def hidden_now() -> bool:
    return _hidden.get()


def continuation_now() -> bool:
    return _continuation.get()


@contextmanager
def continuation_call() -> Iterator[None]:
    """块内模型调用的 ``model_*`` 带 ``data.continuation``：主流跳过它的 start，正文接在前文后面。

    只设 ContextVar、不压 scope 帧：续写是同一次迭代里的接续，run 栈和子树判定都不变。
    """
    token = _continuation.set(True)
    try:
        yield
    finally:
        _continuation.reset(token)


@contextmanager
def use_bus(target: EventTarget) -> Iterator[EventTarget]:
    """块内事件发往 ``target``（根 run 的总线、子代理 / 成员的子总线）。"""
    token = _target.set(target)
    try:
        yield target
    finally:
        _target.reset(token)


@contextmanager
def run_scope(
    kind: str,
    name: str,
    *,
    run_id: str | None = None,
    worker_id: str = "",
    graph_id: str = "",
    tool_call_id: str = _NO_TOOL_CALL,
    detached: bool = False,
    hidden: bool = False,
    sink: Callable[[BusEvent], None] | None = None,
) -> Iterator[Scope]:
    """压一层 scope，退出时弹出。

    - ``detached``：块内事件只进 ``sink``（没给 sink 就丢弃），不进父总线；
    - ``hidden``：块内模型调用的 ``model_*`` 带 ``data.hidden``，主流不出帧；
    - ``tool_call_id`` 缺省继承外层（同 LC：``metadata.tool_call_id`` 随 config 继承给子 run）。
    """
    hidden_token = _hidden.set(True) if hidden else None
    scope = Scope(
        run_id=run_id or new_run_id(),
        kind=kind,
        name=name,
        graph_id=graph_id,
        worker_id=worker_id,
        detached=detached,
        hidden=_hidden.get(),
    )
    entry = _Entry(scope, current_node_frame.get(), tool_call_id or current_tool_call_id())
    stack_token = _stack.set((*_stack.get(), entry))
    target_token = _target.set(CallbackTarget(sink) if sink is not None else None) if detached else None
    try:
        yield scope
    finally:
        if target_token is not None:
            _target.reset(target_token)
        _stack.reset(stack_token)
        if hidden_token is not None:
            _hidden.reset(hidden_token)


def detach_context() -> None:
    """给 ``runtime/detached_context.py`` 调：在复制出来的 context 里清掉出口和 run 栈（对齐稿 F1、I7）。"""
    _target.set(None)
    _stack.set(())
    _hidden.set(False)
    _continuation.set(False)


def current_tool_call_id() -> str:
    stack = _stack.get()
    return stack[-1].tool_call_id if stack else _NO_TOOL_CALL


def frame_scopes(frame: NodeFrame) -> tuple[Scope, Scope]:
    """一个节点帧对应的图、节点两层 scope。"""
    graph = Scope(run_id=frame.root_run_id, kind=SCOPE_GRAPH, name=frame.graph_id, graph_id=frame.graph_id)
    node = Scope(run_id=frame.node_run_id, kind=SCOPE_NODE, name=frame.node)
    return graph, node


def current_position() -> Position:
    """从根到当前的 run 栈：压栈的各层，前面插入它们所在的图 / 节点两层，最后是当前节点帧。

    detached scope 是新的根：它之前的层（包括它压栈时所在的节点帧）不算，后台任务的事件不挂在主图下。
    """
    out: list[Scope] = []
    seen: set[str] = set()
    stale: NodeFrame | None = None

    def add(scope: Scope) -> None:
        if scope.run_id not in seen:
            seen.add(scope.run_id)
            out.append(scope)

    for entry in _stack.get():
        if entry.scope.detached:
            out.clear()
            seen.clear()
            stale = entry.anchor
        elif entry.anchor is not None and entry.anchor is not stale:
            for scope in frame_scopes(entry.anchor):
                add(scope)
        add(entry.scope)
    frame = current_node_frame.get()
    if frame is stale:
        frame = None
    if frame is not None:
        for scope in frame_scopes(frame):
            add(scope)
    return Position(tuple(out), frame, current_tool_call_id())


def deliver(event: BusEvent) -> None:
    """把组装好的事件交给当前出口；没有出口时丢弃。从不抛异常。"""
    target = _target.get()
    if target is None:
        return
    try:
        target.emit(event)
    except Exception:
        logger.debug("failed to deliver %s %s", event.kind, event.name, exc_info=True)


def emit(
    kind: str,
    name: str,
    *,
    data: Mapping[str, Any] | None = None,
    run_id: str | None = None,
    leaf: Scope | None = None,
    tool_call_id: str | None = None,
) -> None:
    """在当前位置组装一条事件并交给当前出口；没有出口时什么都不做。

    ``leaf`` 是事件自己的 run（模型调用），不压栈，只拼在 ``scopes`` 末尾：模型流是异步生成器，
    在里面改 ContextVar 会跨 context 复原出错。``run_id`` 缺省取最内层 scope（custom 事件）。
    """
    if _target.get() is None:
        return
    try:
        event = _build(kind, name, data, run_id, leaf, tool_call_id)
    except Exception:
        logger.debug("failed to build %s %s", kind, name, exc_info=True)
        return
    deliver(event)


def _build(
    kind: str,
    name: str,
    data: Mapping[str, Any] | None,
    run_id: str | None,
    leaf: Scope | None,
    tool_call_id: str | None,
) -> BusEvent:
    position = current_position()
    scopes = position.scopes if leaf is None else (*position.scopes, leaf)
    own = run_id or (scopes[-1].run_id if scopes else new_run_id())
    return BusEvent(
        kind=kind,
        run_id=own,
        name=name,
        parent_run_id=parent_of(scopes, own),
        scopes=scopes,
        graph_id=graph_id_of(scopes),
        node=position.node,
        step=position.step,
        tool_call_id=position.tool_call_id if tool_call_id is None else tool_call_id,
        data=dict(data or {}),
        context=current_run_context(),
    )


def parent_of(scopes: tuple[Scope, ...], run_id: str) -> str | None:
    """``run_id`` 在栈里的上一层；不在栈里时（游离 run）父是栈顶。"""
    for index in range(len(scopes) - 1, -1, -1):
        if scopes[index].run_id == run_id:
            return scopes[index - 1].run_id if index > 0 else None
    return scopes[-1].run_id if scopes else None


def graph_id_of(scopes: tuple[Scope, ...]) -> str:
    return next((scope.graph_id for scope in reversed(scopes) if scope.kind == SCOPE_GRAPH), "")
