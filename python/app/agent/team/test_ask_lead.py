from __future__ import annotations

import json
from typing import Any

from app.agent.graph import route_after_tools
from app.agent.team.ask_lead import asked_question
from app.agent.team.constants import (
    ASK_LEAD_TOOL_NAME,
    SUBMIT_TASK_TOOL_NAME,
    TEAM_MEMBER_TOOL_NAME,
    TEAM_WAIT_TOOL_NAME,
)
from app.agent.team.contracts import TeamTurnContext
from app.agent.team.group_log import build_group_log
from app.agent.team.policy import direct_dispatch_message, direct_turn_done, member_question
from app.agent.team.prompts import direct_turn_message
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage


def _team(**overrides: Any) -> dict:
    role = {"capability": "readonly", "tools": ["text_file"]}
    return TeamTurnContext.model_validate(
        {
            "team_id": "team-1",
            "team_name": "设计组",
            "budget_tokens": 200000,
            "lead": {**role, "id": "lead", "name": "组长"},
            "members": [{**role, "id": "writer", "name": "文案"}],
            **overrides,
        }
    ).to_state("写一版海报文案")


def _call(name: str, call_id: str, **args: Any) -> AIMessage:
    return AIMessage(content="", tool_calls=[{"name": name, "id": call_id, "args": args}])


def _result(call_id: str, payload: dict) -> ToolMessage:
    return ToolMessage(content=json.dumps(payload, ensure_ascii=False), tool_call_id=call_id)


def test_question_counts_only_when_it_ends_this_run() -> None:
    asked = [HumanMessage(content="任务"), _call(ASK_LEAD_TOOL_NAME, "q1", question="面向谁？")]
    assert asked_question(asked) == "面向谁？"
    submitted = [*asked, _call(SUBMIT_TASK_TOOL_NAME, "r1", done=True, summary="好了")]
    assert asked_question(submitted) == ""
    resumed = [*asked, HumanMessage(content="面向白领"), AIMessage(content="写好了")]
    assert asked_question(resumed) == ""


def _events(call_id: str, *events: dict) -> ToolMessage:
    return _result(call_id, {"events": list(events)})


def _event(kind: str, **fields: Any) -> dict:
    return {"type": kind, "member": "writer", "name": "文案", "task_id": "task-1", **fields}


def test_member_question_hands_a_direct_turn_back_to_the_lead() -> None:
    team = _team(direct_member_ids=["writer"])
    human = HumanMessage(content="写一版海报文案")
    dispatch = direct_dispatch_message({"team": team, "messages": [human]})
    call, wait = dispatch.tool_calls
    state: dict[str, Any] = {
        "team": team,
        "messages": [
            human,
            dispatch,
            _result(call["id"], {"ok": True, "task_id": "task-1"}),
            _events(wait["id"], _event("question", question="面向谁？")),
        ],
    }
    assert member_question(state) == ("文案", "面向谁？")
    assert not direct_turn_done(state) and route_after_tools(state) == "agent"
    hint = direct_turn_message(state)
    assert hint is not None and "提了问题" in str(hint.content) and "task_id" in str(hint.content)

    state["messages"] += [
        AIMessage(
            content="",
            tool_calls=[
                {"name": TEAM_MEMBER_TOOL_NAME, "id": "t2", "args": {"member": "writer", "task": "面向白领"}},
                {"name": TEAM_WAIT_TOOL_NAME, "id": "w2", "args": {}},
            ],
        ),
        _result("t2", {"ok": True, "task_id": "task-1"}),
        _events("w2", _event("delivered", ticked=True, summary="三版文案")),
    ]
    assert member_question(state) is None
    assert direct_turn_done(state) and route_after_tools(state) == "end"


def test_group_log_shows_the_question_addressed_to_the_lead() -> None:
    team = _team()
    messages = [
        HumanMessage(content="写一版海报文案", id="h1"),
        AIMessage(
            content="",
            tool_calls=[
                {"name": TEAM_MEMBER_TOOL_NAME, "id": "t1", "args": {"member": "writer", "task": "写文案"}},
                {"name": TEAM_WAIT_TOOL_NAME, "id": "w1", "args": {}},
            ],
        ),
        _result("t1", {"ok": True, "task_id": "task-1"}),
        _events("w1", _event("question", question="面向谁？")),
    ]
    entries = build_group_log(messages, team)
    assert [(entry["speaker"], entry["text"]) for entry in entries[-2:]] == [
        ("组长", "@文案 写文案"),
        ("文案", "@组长 面向谁？"),
    ]
