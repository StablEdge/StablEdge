"""Q315 外部任务执行封顶（sidecar 侧）：工具 → 类别、类别常量与宿主同值、列表层 / 调用层按宿主判定、问不到即拒。"""

from __future__ import annotations

import re
from pathlib import Path
from unittest.mock import patch

import pytest

from app.issues_gate import batch, exec_cap
from app.issues_gate.constants import (
    EXEC_CAP_CATEGORIES,
    EXEC_CAP_CATEGORY_BROWSER,
    EXEC_CAP_CATEGORY_MCP_CALL,
    EXEC_CAP_CATEGORY_ONESHOT,
    EXEC_CAP_CATEGORY_PERSISTENT,
    EXEC_CAP_CATEGORY_PLUGIN_WORKER,
    EXEC_CAP_CATEGORY_PLUGIN_WORKSPACE,
    EXEC_CAP_CATEGORY_SCRIPT_PATH,
    EXEC_CAP_CATEGORY_SKILL_SCRIPT,
    EXEC_CAP_CATEGORY_TASK_GRAPH,
    EXEC_CAP_CATEGORY_TERMINAL_WRITE,
    EXEC_CAP_CATEGORY_WEB_FETCH,
    EXEC_CAP_CATEGORY_WEB_SEARCH,
    FIELD_ALLOWED,
    FIELD_CODE,
    FIELD_MESSAGE,
    ISSUE_EXEC_CAP_DENIED,
)
from app.issues_gate.testing import BatchGate
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id
from app.task_builder.constants import OP_GRAPH_RUN_TASK
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME

THREAD = "thread-external"
RUST_EXEC_CAP = Path(__file__).resolve().parents[3] / "src-tauri" / "src" / "issues" / "exec_cap.rs"
RUST_CODES = Path(__file__).resolve().parents[3] / "src-tauri" / "src" / "issues" / "codes.rs"
DENY = {FIELD_ALLOWED: False, FIELD_CODE: ISSUE_EXEC_CAP_DENIED, FIELD_MESSAGE: f"{ISSUE_EXEC_CAP_DENIED}: 外部任务"}
ALLOW = {FIELD_ALLOWED: True}


class _Gate:
    def __init__(self, reply: object) -> None:
        self.reply = reply
        self.calls: list[tuple[str | None, str]] = []

    async def __call__(self, thread_id: str | None, category: str) -> object:
        self.calls.append((thread_id, category))
        if isinstance(self.reply, BaseException):
            raise self.reply
        return self.reply


@pytest.fixture
def bound_thread():
    token = current_thread_id.set(THREAD)
    yield
    current_thread_id.reset(token)


def _tool(name: str) -> StructuredTool:
    async def _run(**_: object) -> str:
        return "ok"

    return StructuredTool.from_function(coroutine=_run, name=name, description=f"fake {name}")


@pytest.mark.parametrize(
    ("tool", "args", "expected"),
    [
        ("terminal", {"action": "execute", "command": "ls"}, EXEC_CAP_CATEGORY_ONESHOT),
        ("terminal", {"action": "execute", "command": "ls", "mode": "persistent"}, EXEC_CAP_CATEGORY_PERSISTENT),
        ("terminal", {"action": "execute", "script_path": "a.py"}, EXEC_CAP_CATEGORY_SCRIPT_PATH),
        ("terminal", {"action": "write", "shell_id": "s", "input": "x"}, EXEC_CAP_CATEGORY_TERMINAL_WRITE),
        ("terminal", {"action": "read", "shell_id": "s"}, None),
        ("skill", {"action": "run_script"}, EXEC_CAP_CATEGORY_SKILL_SCRIPT),
        ("skill", {"action": "load"}, None),
        ("browser", {"action": "open", "url": "https://x"}, EXEC_CAP_CATEGORY_BROWSER),
        ("fetch_page", {"url": "https://x"}, EXEC_CAP_CATEGORY_WEB_FETCH),
        ("web_search", {"query": "x"}, EXEC_CAP_CATEGORY_WEB_SEARCH),
        ("plugin_worker", {}, EXEC_CAP_CATEGORY_PLUGIN_WORKER),
        ("plugin_workspace", {"action": "invoke_action"}, EXEC_CAP_CATEGORY_PLUGIN_WORKSPACE),
        ("plugin_workspace", {"action": "list"}, None),
        (OP_GRAPH_RUN_TASK, {}, EXEC_CAP_CATEGORY_TASK_GRAPH),
        ("mcp__github__create_issue", {}, EXEC_CAP_CATEGORY_MCP_CALL),
        ("read", {"path": "a"}, None),
        ("issue", {"action": "get"}, None),
    ],
)
def test_category_for_call(tool: str, args: dict, expected: str | None) -> None:
    assert exec_cap.category_for_call(tool, args) == expected


def test_deferred_call_is_classified_by_real_tool() -> None:
    deferred = {"name": "terminal", "arguments": {"action": "execute", "script_path": "a.py"}}
    assert exec_cap.category_for_call(CALL_DEFERRED_TOOL_NAME, deferred) == EXEC_CAP_CATEGORY_SCRIPT_PATH


def test_categories_match_host_wire_values() -> None:
    source = RUST_EXEC_CAP.read_text(encoding="utf-8")
    host = re.findall(r'ExecCategory::\w+ => "([a-z_]+)"', source)
    assert tuple(host) == EXEC_CAP_CATEGORIES
    assert f'pub const {ISSUE_EXEC_CAP_DENIED}: &str = "{ISSUE_EXEC_CAP_DENIED}"' in RUST_CODES.read_text(
        encoding="utf-8"
    )


@pytest.mark.asyncio
@pytest.mark.usefixtures("bound_thread")
async def test_denied_session_hides_whole_tools_and_blocks_calls() -> None:
    gate = _Gate(DENY)
    listed = BatchGate(DENY)
    with patch.object(exec_cap, "_post", gate), patch.object(batch, "_post_batch", listed):
        tools = [_tool(n) for n in ("read", "terminal", "browser", "fetch_page", "mcp__s__t")]
        names = [t.name for t in await exec_cap.filter_exec_cap_tools(tools)]
        assert names == ["read", "terminal"]
        # 列表层只问一次批量（Q-49），类别去重排序。
        expected = (EXEC_CAP_CATEGORY_BROWSER, EXEC_CAP_CATEGORY_MCP_CALL, EXEC_CAP_CATEGORY_WEB_FETCH)
        assert listed.calls == [(THREAD, expected)]
        block = await exec_cap.exec_cap_block("terminal", {"action": "execute", "command": "ls"})
        assert block is not None and block.startswith(ISSUE_EXEC_CAP_DENIED)
        assert await exec_cap.exec_cap_block("read", {"path": "a"}) is None
    assert all(thread == THREAD for thread, _ in gate.calls)


@pytest.mark.asyncio
@pytest.mark.usefixtures("bound_thread")
async def test_allowed_session_keeps_everything() -> None:
    with patch.object(exec_cap, "_post", _Gate(ALLOW)), patch.object(batch, "_post_batch", BatchGate(ALLOW)):
        tools = [_tool(n) for n in ("browser", "web_search")]
        assert await exec_cap.filter_exec_cap_tools(tools) == tools
        assert await exec_cap.exec_cap_block("browser", {"action": "open"}) is None


@pytest.mark.asyncio
@pytest.mark.usefixtures("bound_thread")
@pytest.mark.parametrize("reply", [TimeoutError("slow"), RuntimeError("HTTP 500"), ["junk"], {FIELD_CODE: "x"}])
async def test_unreachable_host_fails_closed(reply: object) -> None:
    with patch.object(exec_cap, "_post", _Gate(reply)), patch.object(batch, "_post_batch", BatchGate(reply)):
        block = await exec_cap.exec_cap_block("web_search", {"query": "x"})
        assert block is not None and block.startswith(ISSUE_EXEC_CAP_DENIED)
        assert await exec_cap.filter_exec_cap_tools([_tool("browser")]) == []


@pytest.mark.asyncio
async def test_every_call_asks_again_without_cache(bound_thread: None) -> None:
    gate = _Gate(ALLOW)
    with patch.object(exec_cap, "_post", gate):
        await exec_cap.exec_cap_block("browser", {})
        await exec_cap.exec_cap_block("browser", {})
    assert len(gate.calls) == 2
