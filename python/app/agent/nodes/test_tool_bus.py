"""``invoke_tool_on_bus``：子代理 / 团队成员工具执行期间压 worker scope，工具自己的 ``tool_*`` 不在其内。"""

from __future__ import annotations

from typing import Any, Final

import pytest

from app.agent.eventbus.bus import EventBus
from app.agent.eventbus.constants import (
    KIND_CUSTOM,
    KIND_TOOL_END,
    KIND_TOOL_START,
    SCOPE_SUBAGENT,
    SCOPE_TEAM_MEMBER,
    WORKER_SCOPE_KINDS,
)
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.events import BusEvent
from app.agent.eventbus.names import CUSTOM_EVENT_WORKER_SPAWNED
from app.agent.eventbus.scope import use_bus
from app.agent.nodes.tool_bus import WORKER_TOOL_SCOPES, invoke_tool_on_bus
from app.agent.runtime.node_frame import NodeFrame, entered_node
from app.agent.team.constants import TEAM_MEMBER_TOOL_NAME
from app.tools.delegate_constants import LEGACY_SUBAGENT_TOOL_NAME, SUBAGENT_TOOL_NAME

_FRAME: Final = NodeFrame("root-1", "node-1", "tools", 1, "primary", "thread-1")
_CALL_ID: Final = "call-1"
_PLAIN_TOOL: Final = "read"


def _tool(name: str) -> Any:
    from app.primitives.tools import StructuredTool

    async def _run(task: str) -> str:
        await dispatch(CUSTOM_EVENT_WORKER_SPAWNED, {"task": task})
        return task

    return StructuredTool.from_function(coroutine=_run, name=name, description=name)


async def _events(name: str) -> dict[str, BusEvent]:
    bus = EventBus()
    with use_bus(bus), entered_node(_FRAME):
        await invoke_tool_on_bus(_tool(name), {"task": "t"}, {"metadata": {"tool_call_id": _CALL_ID}})
    bus.close()
    return {event.kind: event async for event in bus.stream()}


def test_worker_tool_table_covers_subagent_and_team_member() -> None:
    assert WORKER_TOOL_SCOPES == {
        SUBAGENT_TOOL_NAME: SCOPE_SUBAGENT,
        LEGACY_SUBAGENT_TOOL_NAME: SCOPE_SUBAGENT,
        TEAM_MEMBER_TOOL_NAME: SCOPE_TEAM_MEMBER,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(("name", "kind"), sorted(WORKER_TOOL_SCOPES.items()))
async def test_worker_tool_wraps_only_inner_events(name: str, kind: str) -> None:
    events = await _events(name)
    worker = events[KIND_CUSTOM].in_scope(WORKER_SCOPE_KINDS)
    assert worker is not None and worker.kind == kind
    assert events[KIND_CUSTOM].tool_call_id == _CALL_ID  # worker scope 继承外层工具的 tool_call_id
    assert events[KIND_TOOL_START].in_scope(WORKER_SCOPE_KINDS) is None
    assert events[KIND_TOOL_END].in_scope(WORKER_SCOPE_KINDS) is None


@pytest.mark.asyncio
async def test_plain_tool_has_no_worker_scope() -> None:
    events = await _events(_PLAIN_TOOL)
    assert all(event.in_scope(WORKER_SCOPE_KINDS) is None for event in events.values())
