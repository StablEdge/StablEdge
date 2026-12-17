"""#22：规则刷新只拦受新规则管辖目录里的写操作和命令，读照常执行并带上新规则。"""

from __future__ import annotations

import pytest

from app.agent.nodes.tool_node import make_tool_node
from app.agent.services.project_instruction_impact import attach_rules_notice, blocks_on_rule_refresh
from app.agent.services.project_instruction_preflight import (
    PROJECT_INSTRUCTIONS_REFRESH_REQUIRED,
    REFRESHED_RULES_TAG,
    preflight_project_instructions,
)
from app.agent.services.test_project_instruction_preflight import _snapshot, _state
from app.primitives.messages import AIMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.runtime.context import current_project_instructions, current_thread_id

_LOADER = "app.agent.services.project_instruction_preflight.load_project_instructions"
_API = "services/api/main.py"
_DOCS = "docs/readme.md"
_NEW_RULE = "placeholder api rule"
_OPEN = f"<{REFRESHED_RULES_TAG}>"


def _call(call_id: str, name: str, **args: object) -> dict:
    return {"id": call_id, "name": name, "args": dict(args)}


def _read(call_id: str = "r1", path: str = _API) -> dict:
    return _call(call_id, "text_file", action="read", path=path)


def _modify(call_id: str = "w1", path: str = _API) -> dict:
    return _call(call_id, "text_file", action="modify", path=path)


def _command(call_id: str = "t1") -> dict:
    # 只读命令也按写处理：命令能做什么静态看不出来。
    return _call(call_id, "terminal", action="execute", command="git status", working_directory="services/api")


@pytest.fixture
def scoped(monkeypatch):
    root = _snapshot()
    nested = _snapshot(target_path=_API, rule_path="services/api/AGENTS.md", content=_NEW_RULE)

    async def fake_load(_thread_id: str, **kwargs):
        path = str(kwargs.get("tool_path") or "")
        return nested if path.startswith("services/api") else root

    monkeypatch.setattr(_LOADER, fake_load)
    token = current_thread_id.set("thread-impact")
    try:
        yield root
    finally:
        current_thread_id.reset(token)


@pytest.mark.parametrize(
    ("call", "blocked"),
    [
        (_read(), False),
        (_call("s", "text_file", action="search", path="."), False),
        (_call("g", "grep", path="."), False),
        (_call("o", "office", action="read_content", path="a.docx"), False),
        (_call("p", "pdf_read", path="a.pdf"), False),
        (_modify(), True),
        (_call("c", "text_file", action="create", path="a.md"), True),
        (_call("o", "office", action="apply_changes", path="a.docx"), True),
        (_command(), True),
        (_call("t", "terminal", action="write", shell_id="s", input="ls"), True),
        (_call("u", "unknown_tool", path="a"), True),
    ],
)
def test_block_rule_covers_writes_and_commands_only(call: dict, blocked: bool) -> None:
    assert blocks_on_rule_refresh(call) is blocked


@pytest.mark.asyncio
async def test_only_writes_and_commands_under_new_rules_are_blocked(scoped) -> None:
    calls = [_read(), _modify(), _command(), _modify("w2", _DOCS), _call("web", "web_search", query="x")]
    result = await preflight_project_instructions(calls, _state(scoped))
    assert result.refresh_required
    assert [item["tool_call_id"] for _, item in result.rejected] == ["w1", "t1"]
    assert all(item["error_code"] == PROJECT_INSTRUCTIONS_REFRESH_REQUIRED for _, item in result.rejected)
    # 新规则挂在第一条被拦的结果上；同批的读不再重复挂。
    first = str(result.rejected[0][0].content)
    assert _OPEN in first and _NEW_RULE in first and first.endswith(f"</{REFRESHED_RULES_TAG}>")
    assert _NEW_RULE not in str(result.rejected[1][0].content)
    assert result.rules_notice == ("", "")
    assert _NEW_RULE in result.state_update["project_agent_instructions"]


@pytest.mark.asyncio
async def test_read_only_batch_runs_and_carries_new_rules(scoped) -> None:
    result = await preflight_project_instructions([_read(), _read("r2", _DOCS)], _state(scoped))
    assert not result.refresh_required and not result.rejected
    assert result.rules_notice[0] == "r1" and _NEW_RULE in result.rules_notice[1]

    messages = [ToolMessage(content="file body", tool_call_id="r1"), ToolMessage(content="docs", tool_call_id="r2")]
    attached, contents, update = result.attach_rules(messages, {})
    assert str(attached[0].content).startswith("file body") and _NEW_RULE in str(attached[0].content)
    assert attached[1].content == "docs"
    assert contents == {"r1": attached[0].content}
    assert update == result.state_update

    # 读结果进了历史：下一次写同一目录直接放行，不再要求重调。
    following = {**_state(scoped), **update, "messages": attached}
    write = await preflight_project_instructions([_modify()], following)
    assert not write.rejected


@pytest.mark.asyncio
async def test_rules_read_by_one_ai_do_not_unblock_another(scoped) -> None:
    """A 对话读过新规则；B 对话与子代理各自的历史里没有，写和命令仍被拦。"""
    first = await preflight_project_instructions([_read()], _state(scoped))
    attached, _, _ = first.attach_rules([ToolMessage(content="body", tool_call_id="r1")], {})
    thread_a = {**_state(scoped), "messages": attached}
    assert not (await preflight_project_instructions([_modify()], thread_a)).rejected

    thread_b = {**_state(scoped), "messages": [ToolMessage(content="other work", tool_call_id="x")]}
    blocked_b = await preflight_project_instructions([_modify(), _command()], thread_b)
    assert [item["tool_call_id"] for _, item in blocked_b.rejected] == ["w1", "t1"]

    subagent = {**_state(scoped), "messages": []}
    token = current_thread_id.set("subagent-placeholder")
    try:
        blocked_child = await preflight_project_instructions([_command()], subagent)
    finally:
        current_thread_id.reset(token)
    assert blocked_child.refresh_required
    assert [item["tool_call_id"] for _, item in blocked_child.rejected] == ["t1"]


@pytest.mark.asyncio
async def test_request_snapshot_switches_only_after_rules_attach(scoped) -> None:
    request = {"content": scoped["content"], "fingerprint": "before"}
    token = current_project_instructions.set(request)
    try:
        result = await preflight_project_instructions([_read()], _state(scoped))
        # 预检本身不改请求级快照：规则还没挂上。
        assert current_project_instructions.get() is request

        multimodal = [ToolMessage(content=[{"type": "text", "text": "x"}], tool_call_id="r1")]
        _, _, update = result.attach_rules(multimodal, {})
        assert update == {} and current_project_instructions.get() is request

        _, _, update = result.attach_rules([ToolMessage(content="body", tool_call_id="r1")], {})
        switched = current_project_instructions.get()
        assert update == result.state_update
        assert switched["fingerprint"] == update["project_agent_instructions_fingerprint"]
        assert _NEW_RULE in switched["content"]
    finally:
        current_project_instructions.reset(token)


@pytest.mark.asyncio
async def test_blocked_batch_switches_request_snapshot_at_once(scoped) -> None:
    request = {"content": scoped["content"], "fingerprint": "before"}
    token = current_project_instructions.set(request)
    try:
        result = await preflight_project_instructions([_modify()], _state(scoped))
        assert result.refresh_required
        assert (
            current_project_instructions.get()["fingerprint"]
            == (result.state_update["project_agent_instructions_fingerprint"])
        )
    finally:
        current_project_instructions.reset(token)


def test_rules_fall_back_to_first_text_result_and_skip_when_none() -> None:
    multimodal = ToolMessage(content=[{"type": "text", "text": "x"}], tool_call_id="r1")
    messages = [multimodal, ToolMessage("b", tool_call_id="r2")]
    attached, contents = attach_rules_notice(messages, {}, "r1", _NEW_RULE)
    assert _NEW_RULE in str(attached[1].content) and list(contents) == ["r2"]
    only_multimodal = [multimodal]
    unchanged, same = attach_rules_notice(only_multimodal, {}, "r1", _NEW_RULE)
    assert unchanged is only_multimodal and same == {}


@pytest.mark.asyncio
async def test_tool_node_runs_reads_and_blocks_writes_in_the_same_batch(scoped) -> None:
    invoked: list[str] = []

    async def run_tool(action: str, path: str) -> str:
        invoked.append(f"{action}:{path}")
        return f"ok {path}"

    tool = StructuredTool.from_function(coroutine=run_tool, name="text_file", description="test")
    node = make_tool_node([tool])
    calls = [_read(), _modify()]
    result = await node(
        {**_state(scoped), "messages": [AIMessage(content="", tool_calls=calls)], "tool_results": []},
        {"metadata": {}},
    )
    assert invoked == [f"read:{_API}"]
    contents = {message.tool_call_id: str(message.content) for message in result["messages"]}
    assert contents["r1"] == f"ok {_API}"
    assert contents["w1"].startswith(PROJECT_INSTRUCTIONS_REFRESH_REQUIRED) and _NEW_RULE in contents["w1"]
    assert _NEW_RULE in result["project_agent_instructions"]


@pytest.mark.asyncio
async def test_tool_node_attaches_rules_to_a_read_only_batch(scoped) -> None:
    async def run_tool(action: str, path: str) -> str:
        return f"ok {path}"

    tool = StructuredTool.from_function(coroutine=run_tool, name="text_file", description="test")
    result = await make_tool_node([tool])(
        {**_state(scoped), "messages": [AIMessage(content="", tool_calls=[_read()])], "tool_results": []},
        {"metadata": {}},
    )
    content = str(result["messages"][0].content)
    assert content.startswith(f"ok {_API}") and _NEW_RULE in content
    assert _NEW_RULE in result["project_agent_instructions"]
