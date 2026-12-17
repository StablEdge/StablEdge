"""B3 专项（对齐稿 §7.2 末段）：只给 ``configurable.thread_id``、metadata 里没有副本时，7 个读取点都能读到会话 id。

LangGraph 在图入口把 ``configurable.thread_id`` 抄进 ``metadata``；自研执行器也抄，但任何一处重建 config 都可能
丢掉副本。这 7 处必须自己回落到 ``configurable``：

- ``hook_finalize`` / ``graph`` 的 fork / ``skill_install`` 三处走 ``run_config.owner_thread_id``；
- ``tool_confirm.approval_thread_id``、``mcp_adapter.mcp_thread_id``、``memory_tools._memory_thread_id``、
  ``rule_proposal_tool._parent_thread_id`` 四处原本就各自回落。

后两处先看请求级 ``current_thread_id``，用例里显式清空它，确保读到的确实是 config。
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any, Final

import pytest

from app.agent.runtime.run_config import configurable_thread_id, owner_thread_id

THREAD: Final = "thread-b3"
PARENT: Final = "thread-parent"
ONLY_CONFIGURABLE: Final = {"configurable": {"thread_id": THREAD}, "metadata": {}}


@contextmanager
def _no_request_thread() -> Iterator[None]:
    from app.runtime.context import current_thread_id

    token = current_thread_id.set(None)
    try:
        yield
    finally:
        current_thread_id.reset(token)


def _approval(config: dict[str, Any]) -> str:
    from app.agent.nodes.tool_confirm import approval_thread_id

    return approval_thread_id(dict(config.get("metadata") or {}), config)


def _mcp(config: dict[str, Any]) -> str:
    from app.agent.services.mcp_adapter import mcp_thread_id

    return mcp_thread_id(dict(config.get("metadata") or {}), config)


def _memory(config: dict[str, Any]) -> str:
    from app.tools.memory_tools import _memory_thread_id

    return _memory_thread_id(config)


def _rule_proposal(config: dict[str, Any]) -> str:
    from app.tools.rule_proposal_tool import _parent_thread_id

    return _parent_thread_id(config)


READERS: Final[dict[str, Callable[[dict[str, Any]], str]]] = {
    "owner_thread_id": owner_thread_id,
    "tool_confirm": _approval,
    "mcp_adapter": _mcp,
    "memory_tools": _memory,
    "rule_proposal_tool": _rule_proposal,
}


@pytest.mark.parametrize("name", sorted(READERS))
def test_reader_falls_back_to_configurable(name: str) -> None:
    with _no_request_thread():
        assert READERS[name](ONLY_CONFIGURABLE) == THREAD


def test_owner_thread_id_prefers_parent_then_metadata_then_configurable() -> None:
    both = {"configurable": {"thread_id": "fork-child"}, "metadata": {"thread_id": THREAD}}
    parent = {**both, "metadata": {"thread_id": THREAD, "parent_thread_id": PARENT}}
    assert owner_thread_id(both) == THREAD
    assert owner_thread_id(parent) == PARENT
    assert owner_thread_id(None) == ""
    assert owner_thread_id({"configurable": "not-a-mapping"}) == ""
    assert configurable_thread_id({"configurable": {}}) == ""


def test_owner_thread_id_callers_use_shared_helper() -> None:
    """三处改用 ``owner_thread_id`` 的调用方没有退回只读 metadata 的写法（W4 的改动不被回滚）。"""
    import inspect

    from app.agent import graph
    from app.agent.nodes import hook_finalize
    from app.tools import skill_install

    for module in (graph, hook_finalize, skill_install):
        assert "owner_thread_id(" in inspect.getsource(module), module.__name__
