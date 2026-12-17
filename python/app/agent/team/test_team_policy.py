from __future__ import annotations

import json
from typing import Any
from unittest.mock import MagicMock

import pytest
from pydantic import ValidationError

from app.agent.graph import route_after_tools
from app.agent.nodes.agent_node import make_agent_node
from app.agent.nodes.tool_execution import partition_tool_calls
from app.agent.prompts import PromptBuilder
from app.agent.services.mode_policy import MODE_AGENT
from app.agent.services.tool_protocol import READONLY_ACTIONS
from app.agent.team.constants import (
    DIRECT_CALL_PREFIX,
    ROLE_KNOWLEDGE_TOOL_NAME,
    ROLE_MEMORY_TOOL_NAME,
    ROLE_TOOL_GRANTS,
    SUBMIT_TASK_TOOL_NAME,
    TEAM_MEMBER_TOOL_NAME,
    TEAM_TASK_TOOL_NAME,
    TEAM_WAIT_TOOL_NAME,
)
from app.agent.team.contracts import TeamTurnContext
from app.agent.team.member_run import member_tools
from app.agent.team.policy import (
    direct_dispatch_message,
    direct_dispatch_pending,
    direct_turn_done,
    filter_team_tools,
    role_grants,
    team_from,
    team_runtime_metadata,
    team_tool_block,
)
from app.agent.team.prompts import direct_turn_message, lead_system_prompt, member_system_prompt
from app.agent.team.team_runs import MemberJob
from app.api.agent.deps import _get_base_tools, unattended_tool_surface
from app.api.agent.invocation import resolved_mode_signature
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id


def _role(role_id: str, name: str, capability: str = "readonly", tools: list[str] | None = None) -> dict:
    return {
        "id": role_id,
        "name": name,
        "description": f"{name}的描述",
        "capability": capability,
        "model": None,
        "tools": tools or [],
        "role_prompt": f"你是{name}",
    }


def _team(**overrides: Any) -> dict:
    team = TeamTurnContext.model_validate(
        {
            "team_id": "team-1",
            "team_name": "调研组",
            "budget_tokens": 200000,
            "lead": _role("lead", "组长", tools=["text_file"]),
            "members": [
                _role("reader", "读者", tools=["text_file", "pdf_read"]),
                _role("doer", "执行者", "operable", ["text_file", "terminal"]),
            ],
            **overrides,
        }
    )
    return team.to_state("帮我看看这份报告")


def _tool(name: str) -> StructuredTool:
    async def _run(action: str = "") -> str:
        return action

    return StructuredTool.from_function(coroutine=_run, name=name, description=name)


TOOLS = [
    tool for tool in _get_base_tools() if tool.name in {"text_file", "terminal", "pdf_read", "browser", "ask_user"}
] + [_tool(name) for name in ("subagent_tool", TEAM_MEMBER_TOOL_NAME, TEAM_WAIT_TOOL_NAME, TEAM_TASK_TOOL_NAME)]


def test_direct_member_must_belong_to_the_team() -> None:
    with pytest.raises(ValidationError):
        _team(direct_member_ids=["reader", "stranger"])
    assert _team()["direct_task"] == ""
    assert _team(direct_member_ids=["reader"])["direct_task"] == "帮我看看这份报告"


def test_team_snapshot_cannot_cross_thread_boundary() -> None:
    state = {"team": _team(), "team_thread_id": "office-thread"}
    token = current_thread_id.set("normal-thread")
    try:
        assert team_from(state) is None
        assert team_runtime_metadata(state) is None
    finally:
        current_thread_id.reset(token)

    token = current_thread_id.set("office-thread")
    try:
        assert team_from(state) is state["team"]
    finally:
        current_thread_id.reset(token)


def test_team_signature_is_its_own_mode_but_chat_still_wins() -> None:
    assert resolved_mode_signature(chat_mode="agent", harness=False, task_builder=False, team=True) == "agent:team"
    assert resolved_mode_signature(chat_mode="agent", harness=False, task_builder=False, focus=True, team=True) == (
        "agent:team"
    )
    assert resolved_mode_signature(chat_mode="chat", harness=False, task_builder=False, team=True) == "chat"


def test_readonly_roles_get_read_actions_operable_roles_whole_tools() -> None:
    assert role_grants(["text_file", "office"]) == {
        "text_file": READONLY_ACTIONS["text_file"],
        "office": READONLY_ACTIONS["office"],
    }
    assert role_grants(["memory", "conversation"], "operable") == {}
    assert role_grants(["text_file", "terminal"], "operable") == {"text_file": None, "terminal": None}
    assert role_grants(["browser"]) == {"browser": None}
    assert set(role_grants(["analyze_image"])) == {"analyze_image", "analyze_images", "view_image"}
    assert role_grants(["unknown"]) == {}


def test_role_tools_come_from_agent_lite_without_delegation_or_asking_the_user() -> None:
    lite = set(unattended_tool_surface())
    granted = {name for names in ROLE_TOOL_GRANTS.values() for name in names}
    assert granted <= lite
    assert not granted & {
        "subagent_tool",
        TEAM_MEMBER_TOOL_NAME,
        "ask_user",
        "todo_write",
        "plugin_workspace",
        "memory",
        "conversation",
    }


def test_ordinary_turns_never_see_team_member() -> None:
    names = [tool.name for tool in filter_team_tools(TOOLS, {})]
    assert TEAM_MEMBER_TOOL_NAME not in names
    assert "subagent_tool" in names


def test_lead_sees_only_its_whitelist_plus_team_tools() -> None:
    names = [tool.name for tool in filter_team_tools(TOOLS, {"team": _team()})]
    assert sorted(names) == sorted(
        ["ask_user", TEAM_MEMBER_TOOL_NAME, TEAM_TASK_TOOL_NAME, TEAM_WAIT_TOOL_NAME, "text_file"]
    )
    plain = {tool.name for tool in filter_team_tools(TOOLS, {})}
    assert not plain & {TEAM_TASK_TOOL_NAME, TEAM_WAIT_TOOL_NAME}


def test_member_tools_follow_role_and_always_submit() -> None:
    job = MemberJob(member_id="reader", name="读者", task_id="task-1", worker_id="w1")
    reader = _team()["members"][0]
    tools = member_tools(TOOLS, reader, job, "office-thread")
    names = sorted(tool.name for tool in tools)
    own = [ROLE_MEMORY_TOOL_NAME, ROLE_KNOWLEDGE_TOOL_NAME]
    assert names == sorted(["ask_lead", "pdf_read", *own, SUBMIT_TASK_TOOL_NAME, "text_file"])
    text_file = next(tool for tool in tools if tool.name == "text_file")
    schema = json.dumps(convert_to_tool_schema(text_file)["function"]["parameters"])
    assert '"read"' in schema and '"search"' in schema
    assert '"create"' not in schema and '"modify"' not in schema
    doer = member_tools(TOOLS, _team()["members"][1], job, "office-thread")
    assert {"terminal", "text_file", SUBMIT_TASK_TOOL_NAME} <= {tool.name for tool in doer}
    assert "report_result" not in {tool.name for tool in doer}


def test_member_graph_keeps_its_own_memory_and_files_but_no_lead_tools() -> None:
    job = MemberJob(member_id="reader", name="读者", task_id="task-1", worker_id="w1")
    tools = [*member_tools(TOOLS, _team()["members"][0], job, "office-thread"), _tool(TEAM_MEMBER_TOOL_NAME)]
    member = {"subagent_label": "team:reader"}
    names = {tool.name for tool in filter_team_tools(tools, member)}
    assert {ROLE_MEMORY_TOOL_NAME, ROLE_KNOWLEDGE_TOOL_NAME, SUBMIT_TASK_TOOL_NAME} <= names
    assert TEAM_MEMBER_TOOL_NAME not in names
    assert team_tool_block(ROLE_MEMORY_TOOL_NAME, {"action": "search"}, member) is None
    assert team_tool_block(ROLE_KNOWLEDGE_TOOL_NAME, {"action": "list"}, member) is None
    assert team_tool_block(TEAM_TASK_TOOL_NAME, {}, member) is not None
    plain_subagent = {"subagent_label": "researcher"}
    assert ROLE_MEMORY_TOOL_NAME not in {tool.name for tool in filter_team_tools(tools, plain_subagent)}
    assert team_tool_block(ROLE_MEMORY_TOOL_NAME, {}, plain_subagent) is not None


def test_member_keeps_own_tools_after_graph_drops_the_label() -> None:
    """子图 state 只留 ``AgentState`` 声明过的键，实例标签进不了节点，要靠 ``member_scope``。"""
    import asyncio

    from app.agent.runtime.builder import AgentGraphBuilder
    from app.agent.runtime.constants import DEFAULT_RECURSION_LIMIT, END, START
    from app.agent.state import AgentState
    from app.agent.team.member_scope import member_scope

    job = MemberJob(member_id="reader", name="读者", task_id="task-1", worker_id="w1")
    tools = member_tools(TOOLS, _team()["members"][0], job, "office-thread")
    seen: dict[str, set[str]] = {}

    def node(state: dict) -> dict:
        assert state.get("subagent_label") is None
        seen["names"] = {tool.name for tool in filter_team_tools(tools, state)}
        return {}

    graph = AgentGraphBuilder(AgentState, graph_id="test")
    graph.add_node("agent", node)
    graph.add_edge(START, "agent")
    graph.add_edge("agent", END)
    initial = {"messages": [HumanMessage("x")], "subagent_label": "team:reader", "chat_mode": MODE_AGENT}
    with member_scope("team:reader", "office-thread"):
        asyncio.run(graph.compile().arun(initial, recursion_limit=DEFAULT_RECURSION_LIMIT))
    assert {ROLE_MEMORY_TOOL_NAME, ROLE_KNOWLEDGE_TOOL_NAME} <= seen["names"]
    asyncio.run(graph.compile().arun(initial, recursion_limit=DEFAULT_RECURSION_LIMIT))
    assert ROLE_MEMORY_TOOL_NAME not in seen["names"]


def test_tool_guard_blocks_outside_the_lead_whitelist() -> None:
    assert team_tool_block(TEAM_MEMBER_TOOL_NAME, {}, {}) is not None
    assert team_tool_block("terminal", {"action": "execute"}, {}) is None
    meta = {"team": _team()}
    assert team_tool_block("text_file", {"action": "read"}, meta) is None
    assert team_tool_block("text_file", {"action": "write"}, meta) is not None
    assert team_tool_block("subagent_tool", {"name": "researcher"}, meta) is not None
    assert team_tool_block(TEAM_MEMBER_TOOL_NAME, {"member": "reader"}, meta) is None


def test_team_calls_run_one_by_one_in_the_order_the_lead_wrote() -> None:
    def call(call_id: str, name: str) -> dict:
        return {"name": name, "id": call_id, "args": {"member": "reader", "task": "x"}}

    calls = [call("a", TEAM_MEMBER_TOOL_NAME), call("b", TEAM_MEMBER_TOOL_NAME), call("c", TEAM_WAIT_TOOL_NAME)]
    assert partition_tool_calls(calls) == [(False, calls)]


def test_direct_task_is_handed_over_once() -> None:
    team = _team(direct_member_ids=["reader"])
    state: dict[str, Any] = {"team": team, "messages": [HumanMessage(content="帮我看看这份报告")]}
    assert team_runtime_metadata(state)["direct_task"] == "帮我看看这份报告"

    call = AIMessage(content="", tool_calls=[{"name": TEAM_MEMBER_TOOL_NAME, "id": "t1", "args": {}}])
    state["messages"].append(call)
    assert team_runtime_metadata(state)["direct_task"] == "帮我看看这份报告"

    state["messages"].append(ToolMessage(content="{}", tool_call_id="t1"))
    assert team_runtime_metadata(state)["direct_task"] == ""
    assert team_runtime_metadata({}) is None


def test_direct_turn_hint_names_the_member_only_on_direct_turns() -> None:
    hint = direct_turn_message({"team": _team(direct_member_ids=["reader"])})
    assert hint is not None
    assert "「读者」" in str(hint.content)
    assert direct_turn_message({"team": _team()}) is None
    assert direct_turn_message({}) is None


def _result(call_id: str, payload: dict) -> ToolMessage:
    return ToolMessage(content=json.dumps(payload, ensure_ascii=False), tool_call_id=call_id)


def _event(kind: str, member: str = "reader", **fields: Any) -> dict:
    return {"type": kind, "member": member, "name": "读者", "task_id": "task-1", **fields}


def test_direct_turn_is_dispatched_without_the_lead_and_ends_after_the_reply() -> None:
    team = _team(direct_member_ids=["reader"])
    state: dict[str, Any] = {"team": team, "messages": [HumanMessage(content="帮我看看这份报告")]}
    assert direct_dispatch_pending(state) and not direct_turn_done(state)
    assert not direct_dispatch_pending({"team": _team(), "messages": state["messages"]})

    dispatch = direct_dispatch_message(state)
    call, wait = dispatch.tool_calls
    assert call["name"] == TEAM_MEMBER_TOOL_NAME and call["id"].startswith(DIRECT_CALL_PREFIX)
    assert call["args"] == {"member": "reader", "task": "帮我看看这份报告"}
    assert wait["name"] == TEAM_WAIT_TOOL_NAME
    state["messages"].append(dispatch)
    assert not direct_dispatch_pending(state) and route_after_tools(state) == "agent"

    state["messages"].append(_result(call["id"], {"ok": True, "member": "reader", "task_id": "task-1"}))
    assert route_after_tools(state) == "agent"
    state["messages"].append(_result(wait["id"], {"events": [_event("delivered", summary="好")]}))
    assert route_after_tools(state) == "end"


@pytest.mark.asyncio
async def test_lead_node_hands_a_direct_turn_over_without_calling_its_model() -> None:
    engine = MagicMock()
    engine.get_llm.side_effect = AssertionError("负责人模型不该被调用")
    node = make_agent_node(engine, TOOLS, PromptBuilder())
    state = {"team": _team(direct_member_ids=["reader"]), "messages": [HumanMessage(content="帮我看看这份报告")]}
    update = await node(state, None)
    assert update["iteration"] == 1
    assert update["messages"][0].tool_calls[0]["args"]["member"] == "reader"


def test_rejected_direct_dispatch_goes_back_to_the_lead() -> None:
    team = _team(direct_member_ids=["reader"])
    human = HumanMessage(content="帮我看看这份报告")
    dispatch = direct_dispatch_message({"team": team, "messages": [human]})
    call, wait = dispatch.tool_calls
    busy = _result(call["id"], {"error": {"code": "member_busy", "message": "忙"}})
    messages = [human, dispatch, busy]
    for events, done in [
        ([], False),
        ([_event("question", question="哪份？")], False),
        ([_event("failed", error="boom")], True),
        ([_event("cancelled")], True),
        ([_event("delivered", member="doer")], False),
    ]:
        state = {"team": team, "messages": [*messages, _result(wait["id"], {"events": events})]}
        assert direct_turn_done(state) is done
    assert not direct_turn_done({"team": _team(), "messages": messages})


def _two_member_turn() -> tuple[dict, list[Any], str]:
    team = _team(direct_member_ids=["reader", "doer"])
    human = HumanMessage(content="帮我看看这份报告")
    dispatch = direct_dispatch_message({"team": team, "messages": [human]})
    *calls, wait = dispatch.tool_calls
    assert [call["args"] for call in calls] == [
        {"member": "reader", "task": "帮我看看这份报告"},
        {"member": "doer", "task": "帮我看看这份报告"},
    ]
    assert len({call["id"] for call in calls}) == 2 and all(c["id"].startswith(DIRECT_CALL_PREFIX) for c in calls)
    assert wait["name"] == TEAM_WAIT_TOOL_NAME
    return team, [human, dispatch, *(_result(c["id"], {"ok": True}) for c in calls)], wait["id"]


def test_two_member_direct_turn_keeps_waiting_until_both_are_back() -> None:
    team, messages, wait_id = _two_member_turn()
    consult = {"type": "consult", "from": "reader", "to": "doer", "question": "q", "answer": "a"}
    first = _result(wait_id, {"events": [consult, _event("delivered", ticked=True)], "running": [{"member": "doer"}]})
    state = {"team": team, "messages": [*messages, first]}
    assert route_after_tools(state) == "agent" and direct_dispatch_pending(state)
    again = direct_dispatch_message(state)
    assert [call["name"] for call in again.tool_calls] == [TEAM_WAIT_TOOL_NAME]
    second = _result(again.tool_calls[0]["id"], {"events": [_event("delivered", "doer", ticked=True)], "running": []})
    assert route_after_tools({"team": team, "messages": [*state["messages"], again, second]}) == "end"


def test_two_member_direct_turn_hands_only_trouble_to_the_lead() -> None:
    team, messages, wait_id = _two_member_turn()
    unticked = _event("delivered", "doer", ticked=False)
    state = {
        "team": team,
        "messages": [*messages, _result(wait_id, {"events": [unticked], "running": [{"member": "reader"}]})],
    }
    assert route_after_tools(state) == "agent" and not direct_dispatch_pending(state)
    hint = str(direct_turn_message(state).content)
    assert "没打勾" in hint and "「读者」、「执行者」" in hint and "team_wait" in hint
    lead_wait = AIMessage(content="我问问他", tool_calls=[{"name": TEAM_WAIT_TOOL_NAME, "id": "lead-wait", "args": {}}])
    back = _result("lead-wait", {"events": [_event("delivered", ticked=True)], "running": []})
    assert route_after_tools({"team": team, "messages": [*state["messages"], lead_wait, back]}) == "end"
    redispatch = AIMessage(content="", tool_calls=[{"name": TEAM_MEMBER_TOOL_NAME, "id": "again", "args": {}}])
    done_but_redispatched = [*state["messages"], lead_wait, back, redispatch, _result("again", {"ok": True})]
    assert route_after_tools({"team": team, "messages": done_but_redispatched}) == "agent"


def test_two_member_direct_turn_with_a_refused_member_goes_to_the_lead() -> None:
    team, messages, wait_id = _two_member_turn()
    messages[-1] = _result(messages[-1].tool_call_id, {"error": {"code": "member_busy", "message": "忙"}})
    first = _result(wait_id, {"events": [_event("delivered", ticked=True)], "running": []})
    state = {"team": team, "messages": [*messages, first]}
    assert route_after_tools(state) == "agent" and not direct_dispatch_pending(state)
    assert "没能交给他" in str(direct_turn_message(state).content)


def test_group_log_rides_along_only_when_members_are_dispatched() -> None:
    call = AIMessage(content="我来安排", tool_calls=[{"name": TEAM_MEMBER_TOOL_NAME, "id": "t1", "args": {}}])
    state = {"team": _team(), "messages": [HumanMessage(content="开始吧", id="h1"), call]}
    assert [entry["speaker"] for entry in team_runtime_metadata(state)["group_log"]] == ["用户", "组长", "组长"]
    reading = AIMessage(content="", tool_calls=[{"name": "text_file", "id": "t2", "args": {}}])
    assert "group_log" not in team_runtime_metadata({**state, "messages": [*state["messages"], reading]})


def test_lead_prompt_lists_members_and_protocol() -> None:
    assert lead_system_prompt(None) is None
    text = lead_system_prompt(_team())
    assert text is not None
    assert "团队「调研组」的负责人「组长」" in text
    assert "id `reader`｜读者｜只读" in text
    assert "id `doer`｜执行者｜可操作" in text
    assert TEAM_MEMBER_TOOL_NAME in text and TEAM_WAIT_TOOL_NAME in text and TEAM_TASK_TOOL_NAME in text
    assert "全部卡片验收通过之后才回复用户" in text
    assert "你是组长" in text


def test_member_prompt_puts_constraints_before_role() -> None:
    team = _team()
    reader = member_system_prompt(team, team["members"][0])
    doer = member_system_prompt(team, team["members"][1])
    assert "只读成员" in reader and SUBMIT_TASK_TOOL_NAME in reader and "report_result" not in reader
    assert reader.index("## 必须遵守") < reader.index("## 你的角色") < reader.index("你是读者")
    assert "修改文件、执行命令" in doer
    assert "ask_colleague" in reader and reader.index("你是读者") < reader.index("## 同事")
    assert "id `doer`｜执行者" in reader and "id `reader`" not in reader
    alone = member_system_prompt({**team, "members": team["members"][:1]}, team["members"][0])
    assert "ask_colleague" not in alone and "## 同事" not in alone


@pytest.mark.asyncio
async def test_prompt_builder_uses_lead_role_on_team_turns() -> None:
    state = {"chat_mode": MODE_AGENT, "harness": False, "long_term_memory": ""}
    plain = await PromptBuilder().build(state, [])
    lead = await PromptBuilder().build({**state, "team": _team()}, [])
    assert "团队「调研组」的负责人" not in plain
    assert "团队「调研组」的负责人「组长」" in lead


@pytest.mark.asyncio
async def test_prompt_builder_rejects_team_state_owned_by_another_thread() -> None:
    state = {
        "chat_mode": MODE_AGENT,
        "harness": False,
        "long_term_memory": "",
        "team": _team(),
        "team_thread_id": "office-thread",
    }
    token = current_thread_id.set("normal-thread")
    try:
        prompt = await PromptBuilder().build(state, [])
    finally:
        current_thread_id.reset(token)
    assert "团队「调研组」的负责人" not in prompt


@pytest.mark.asyncio
async def test_shared_prompt_builder_does_not_leak_team_prompt_into_next_plain_turn() -> None:
    builder = PromptBuilder()
    base = {"chat_mode": MODE_AGENT, "harness": False, "long_term_memory": ""}
    token = current_thread_id.set("office-thread")
    try:
        lead = await builder.build({**base, "team": _team(), "team_thread_id": "office-thread"}, [])
    finally:
        current_thread_id.reset(token)

    token = current_thread_id.set("normal-thread")
    try:
        plain = await builder.build({**base, "team": None, "team_thread_id": None}, [])
    finally:
        current_thread_id.reset(token)
    assert "团队「调研组」的负责人「组长」" in lead
    assert "团队「调研组」的负责人" not in plain
