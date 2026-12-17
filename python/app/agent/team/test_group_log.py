from __future__ import annotations

import json

from app.agent.team.constants import (
    DIRECT_CALL_PREFIX,
    GROUP_LOG_TOTAL_CHARS,
    TEAM_MEMBER_TOOL_NAME,
    TEAM_WAIT_TOOL_NAME,
)
from app.agent.team.group_log import build_group_log, group_context
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage

TEAM = {
    "lead": {"name": "组长"},
    "members": [{"id": "reader", "name": "读者"}, {"id": "writer", "name": "写手"}],
}


def _call(call_id: str, member: str, task: str) -> dict:
    return {"name": TEAM_MEMBER_TOOL_NAME, "id": call_id, "args": {"member": member, "task": task}}


def _answer(call_id: str, member: str, name: str, answer: str, message_id: str) -> ToolMessage:
    payload = {"ok": True, "member": member, "name": name, "answer": answer}
    return ToolMessage(content=json.dumps(payload, ensure_ascii=False), tool_call_id=call_id, id=message_id)


def _conversation() -> list:
    return [
        HumanMessage(content="写一篇报告", id="u1"),
        AIMessage(content="先让读者查资料", id="a1", tool_calls=[_call("c1", "reader", "查资料")]),
        _answer("c1", "reader", "读者", "资料在这里", "r1"),
        AIMessage(content=[{"type": "text", "text": "资料齐了"}], id="a2"),
        HumanMessage(content="写手你来写", id="u2"),
        AIMessage(content="", id="a3", tool_calls=[_call(f"{DIRECT_CALL_PREFIX}x", "writer", "写手你来写")]),
        ToolMessage(content="{}", tool_call_id="other", id="noise"),
    ]


def test_log_keeps_speeches_dispatches_and_results_but_not_direct_relays() -> None:
    log = build_group_log(_conversation(), TEAM)
    assert [(entry["id"], entry["speaker"], entry["text"]) for entry in log] == [
        ("u1", "用户", "写一篇报告"),
        ("a1", "组长", "先让读者查资料"),
        ("c1", "组长", "@读者 查资料"),
        ("r1", "读者", "资料在这里"),
        ("a2", "组长", "资料齐了"),
        ("u2", "用户", "写手你来写"),
    ]
    assert log[2]["to"] == "reader" and log[3]["member"] == "reader"


def test_log_reads_background_deliveries_steer_and_mid_turn_messages() -> None:
    wait = {
        "events": [
            {"type": "user_message", "text": "顺便看下 B 公司"},
            {"type": "delivered", "member": "reader", "name": "读者", "summary": "A 公司资料齐了"},
            {"type": "failed", "member": "writer", "name": "写手", "error": "boom"},
        ]
    }
    messages = [
        HumanMessage(content="查资料", id="u1"),
        AIMessage(content="", id="a1", tool_calls=[_call("c1", "reader", "查 A 公司")]),
        ToolMessage(content=json.dumps({"ok": True, "task_id": "task-1"}), tool_call_id="c1", id="r1"),
        AIMessage(content="", id="a2", tool_calls=[{"name": TEAM_WAIT_TOOL_NAME, "id": "w1", "args": {}}]),
        ToolMessage(content=json.dumps(wait, ensure_ascii=False), tool_call_id="w1", id="r2"),
        AIMessage(
            content="",
            id="a3",
            tool_calls=[
                {
                    "name": TEAM_MEMBER_TOOL_NAME,
                    "id": "c2",
                    "args": {"action": "steer", "member": "reader", "task": "加上 B"},
                }
            ],
        ),
    ]
    log = build_group_log(messages, TEAM)
    assert [(entry["id"], entry["speaker"], entry["text"]) for entry in log] == [
        ("u1", "用户", "查资料"),
        ("c1", "组长", "@读者 查 A 公司"),
        ("w1:0", "用户", "顺便看下 B 公司"),
        ("w1:1", "读者", "A 公司资料齐了"),
        ("c2", "组长", "@读者 补充要求：加上 B"),
    ]


def test_member_sees_only_what_is_new_and_not_its_own_work() -> None:
    log = build_group_log(_conversation(), TEAM)
    news, seen = group_context(log, "writer", "", "写手你来写")
    assert seen == "u2"
    assert "读者：资料在这里" in news and "组长：@读者 查资料" in news
    assert "写手你来写" not in news

    news, _ = group_context(log, "reader", "r1", "整理一下")
    assert "资料在这里" not in news and "查资料" not in news
    assert "组长：资料齐了" in news and "用户：写手你来写" in news

    assert group_context(log, "reader", "u2", "x") == ("", "u2")
    assert group_context([], "reader", "old", "x") == ("", "old")


def test_context_keeps_the_newest_messages_within_budget() -> None:
    log = [{"id": f"m{i}", "speaker": "用户", "member": "", "to": "", "text": f"{i}" * 700} for i in range(20)]
    news, seen = group_context(log, "reader", "", "x")
    assert seen == "m19"
    assert len(news) <= GROUP_LOG_TOTAL_CHARS + 100
    assert news.endswith("19" * 700) and "0" * 700 not in news
