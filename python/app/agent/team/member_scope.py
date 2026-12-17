"""成员子图运行期间的身份（实例标签与办公室对话 id）。

``subagent_label`` / ``parent_thread_id`` 不在 ``AgentState`` 的声明里，LangGraph 会把它们从子图
state 里丢掉，节点读不到；成员跑子图时把身份放进这里，子图的任务都在这个上下文里创建。
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass

from app.runtime.context import current_thread_id


@dataclass(frozen=True, slots=True)
class MemberIdentity:
    label: str
    parent_thread_id: str


_current: ContextVar[MemberIdentity | None] = ContextVar("team_member_scope", default=None)


@contextmanager
def member_scope(label: str, parent_thread_id: str) -> Iterator[None]:
    token = _current.set(MemberIdentity(label, parent_thread_id))
    try:
        yield
    finally:
        _current.reset(token)


def current_member() -> MemberIdentity | None:
    """成员身份只在其办公室对话的请求里生效；别的对话的请求读到残留也当作没有。"""
    member = _current.get()
    if member is None:
        return None
    request_thread = current_thread_id.get()
    if request_thread and request_thread != member.parent_thread_id:
        return None
    return member
