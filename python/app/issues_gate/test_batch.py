"""Q-49 Q2-D 工具列表批量判定：整批问不到即拒、回包缺项即拒、只认 ``allowed is True``、任务库忙整批重试一次、
两道守门合成一次询问、路由与上限和宿主一致。"""

from __future__ import annotations

import re
from collections.abc import Iterator
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.issues_gate import batch
from app.issues_gate.constants import (
    EXEC_CAP_CATEGORIES,
    FIELD_ALLOWED,
    FIELD_CODE,
    ISSUE_EXEC_CAP_DENIED,
    WHOLE_TOOL_ACTIONS,
)
from app.issues_gate.testing import BatchGate
from app.issues_gate.tool_filter import filter_gated_tools
from app.issues_gate.transport_constants import (
    EXEC_GATES_ROUTE,
    FIELD_REASON,
    FIELD_RESULTS,
    ISSUE_GATE_STORE_BUSY,
)
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id
from app.task_builder.constants import OP_GRAPH_RUN_TASK

THREAD = "thread-batch"
BROWSER = "browser"
TASK_GRAPH = "task_graph"
ACTIONS = [BROWSER, TASK_GRAPH]
ALLOW = {FIELD_ALLOWED: True}
DENY = {FIELD_ALLOWED: False, FIELD_CODE: ISSUE_EXEC_CAP_DENIED}
BUSY = {**DENY, FIELD_REASON: ISSUE_GATE_STORE_BUSY}
HOST_SERVER = Path(__file__).resolve().parents[3] / "src-tauri" / "src" / "security" / "server"


def _tool(name: str) -> StructuredTool:
    async def _run(**_: object) -> str:
        return "ok"

    return StructuredTool.from_function(coroutine=_run, name=name, description=f"fake {name}")


def _replies(*items: dict[str, object]) -> list[dict[str, object]]:
    return [{FIELD_RESULTS: item} for item in items]


@pytest.fixture
def bound_thread() -> Iterator[None]:
    token = current_thread_id.set(THREAD)
    yield
    current_thread_id.reset(token)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "gate",
    [
        BatchGate(httpx.ConnectError("refused")),
        BatchGate(RuntimeError("HTTP 400")),
        BatchGate(TimeoutError("slow")),
        BatchGate(["junk"]),
        BatchGate({FIELD_RESULTS: "junk"}),
        BatchGate({FIELD_CODE: "x"}),
        BatchGate({BROWSER: ALLOW}, per_action=True),
    ],
    ids=["unreachable", "http-error", "timeout", "not-dict", "results-not-dict", "no-results", "missing-item"],
)
async def test_whole_batch_fails_closed(gate: BatchGate) -> None:
    with patch.object(batch, "_post_batch", gate):
        assert await batch.denied_actions(THREAD, ACTIONS) == set(ACTIONS)
    assert gate.calls and all(call == (THREAD, (BROWSER, TASK_GRAPH)) for call in gate.calls)


@pytest.mark.asyncio
async def test_only_strict_true_is_allowed() -> None:
    gate = BatchGate({BROWSER: {FIELD_ALLOWED: "yes"}, TASK_GRAPH: ALLOW}, per_action=True)
    with patch.object(batch, "_post_batch", gate):
        assert await batch.denied_actions(THREAD, ACTIONS) == {BROWSER}


@pytest.mark.asyncio
async def test_busy_item_retries_whole_batch_once() -> None:
    post = AsyncMock(side_effect=_replies({BROWSER: ALLOW, TASK_GRAPH: BUSY}, {BROWSER: ALLOW, TASK_GRAPH: ALLOW}))
    with patch.object(batch, "_post_batch", post):
        assert await batch.denied_actions(THREAD, ACTIONS) == set()
    assert post.await_count == 2


@pytest.mark.asyncio
async def test_busy_twice_stays_denied() -> None:
    post = AsyncMock(side_effect=_replies({BROWSER: ALLOW, TASK_GRAPH: BUSY}, {BROWSER: ALLOW, TASK_GRAPH: BUSY}))
    with patch.object(batch, "_post_batch", post):
        assert await batch.denied_actions(THREAD, ACTIONS) == {TASK_GRAPH}
    assert post.await_count == 2


@pytest.mark.asyncio
async def test_plain_denial_is_not_retried() -> None:
    gate = BatchGate(DENY)
    with patch.object(batch, "_post_batch", gate):
        assert await batch.denied_actions(THREAD, ACTIONS) == set(ACTIONS)
    assert len(gate.calls) == 1


@pytest.mark.asyncio
async def test_nothing_to_ask_does_not_ask() -> None:
    gate = BatchGate(DENY)
    with patch.object(batch, "_post_batch", gate):
        assert await batch.denied_actions(THREAD, []) == set()
    assert gate.calls == []


@pytest.mark.asyncio
@pytest.mark.usefixtures("bound_thread")
async def test_both_gates_ask_once_and_drop_only_denied_tools() -> None:
    names = ["read", "terminal", BROWSER, "fetch_page", "plugin_worker", OP_GRAPH_RUN_TASK, "mcp__s__t"]
    tools = [_tool(name) for name in names]
    replies = {a: ALLOW for a in ("browser", "web_fetch", "task_graph", "mcp_call")}
    gate = BatchGate({**replies, "plugin_worker": DENY}, per_action=True)
    with patch.object(batch, "_post_batch", gate):
        kept = [t.name for t in await filter_gated_tools(tools)]
    assert kept == ["read", "terminal", BROWSER, "fetch_page", OP_GRAPH_RUN_TASK, "mcp__s__t"]
    assert gate.calls == [(THREAD, ("browser", "mcp_call", "plugin_worker", "task_graph", "web_fetch"))]


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", [None, "  "])
async def test_no_thread_keeps_list_without_asking(scope: str | None) -> None:
    gate = BatchGate(DENY)
    token = current_thread_id.set(scope)
    try:
        with patch.object(batch, "_post_batch", gate):
            tools = [_tool(BROWSER), _tool(OP_GRAPH_RUN_TASK)]
            assert await filter_gated_tools(tools) == tools
    finally:
        current_thread_id.reset(token)
    assert gate.calls == []


def test_route_and_limit_match_host() -> None:
    assert f'"{EXEC_GATES_ROUTE}"' in (HOST_SERVER / "mod.rs").read_text(encoding="utf-8")
    route = (HOST_SERVER / "routes" / "exec_gates.rs").read_text(encoding="utf-8")
    found = re.search(r"pub const EXEC_GATES_MAX_ACTIONS: usize = (\d+);", route)
    assert found is not None
    # 列表层一次最多问「间接执行动作 ∪ 封顶类别」这么多项，必须在宿主上限之内，否则整批 400 被拒。
    assert len(set(WHOLE_TOOL_ACTIONS.values()) | set(EXEC_CAP_CATEGORIES)) <= int(found.group(1))
