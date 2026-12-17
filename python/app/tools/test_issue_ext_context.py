"""``issue_ext_context``（0.4.7 P11）：打包、脱敏、逐条与整包截断、出卡那一轮保留、宿主不收时不打包。"""

from __future__ import annotations

import asyncio
from typing import Any

from app.primitives.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from app.runtime.context import current_messages
from app.tools import issue_ext_context as ctx
from app.tools import issue_ext_context_constants as c


def _thread() -> list[Any]:
    return [
        SystemMessage(content="sys", id="s0"),
        HumanMessage(content="帮我看看 13812345678 的报销", id="u1"),
        AIMessage(
            content="好的",
            id="a1",
            tool_calls=[{"id": "t1", "name": "issue", "args": {"token": "sk-" + "x" * 24}}],
        ),
        ToolMessage(content="结果 " + "y" * (c.TOOL_RESULT_MAX_BYTES + 10), tool_call_id="t1", id="r1"),
        HumanMessage(content=[{"type": "text", "text": "同意"}, {"type": "image", "name": "a.png", "data": "QUJD"}]),
    ]


def test_build_bundle_roles_tools_redaction() -> None:
    bundle = ctx.build_bundle(_thread(), 0, model="m1", card={"decision": "approve"}, base_context_ref=None)
    roles = [m[c.M_ROLE] for m in bundle[c.B_MESSAGES]]
    assert roles == [c.ROLE_USER, c.ROLE_ASSISTANT, c.ROLE_USER, c.ROLE_CARD]
    assert "138****5678" in bundle[c.B_MESSAGES][0][c.M_TEXT]
    assert bundle[c.B_MESSAGES][2][c.M_MESSAGE_ID] == "#4"
    attachment = bundle[c.B_MESSAGES][2][c.M_ATTACHMENTS][0]
    assert attachment[c.A_NAME] == "a.png" and attachment[c.A_SIZE] == len("QUJD")
    (call,) = bundle[c.B_TOOL_CALLS]
    assert "sk-" not in call[c.TC_ARGS_JSON]
    assert call[c.M_TRUNCATED] and call[c.TC_RESULT_TEXT].endswith(c.TRUNCATED_SUFFIX)
    assert len(call[c.TC_RESULT_TEXT].encode()) <= c.TOOL_RESULT_MAX_BYTES
    assert bundle[c.B_TRUNCATED] and bundle[c.B_TRUNCATION][c.T_PER_ITEM_TRUNCATED] == 1
    assert bundle[c.B_REDACTION][c.R_TOTAL] >= 2
    assert bundle[c.B_MODEL] == "m1" and bundle[c.B_UPTO_SEGMENT] == len(_thread())


def test_start_after_base() -> None:
    thread = _thread()
    assert ctx.start_after(thread, "a1") == 3
    assert ctx.start_after(thread, "missing") is None
    assert ctx.start_after(thread, None) is None


def test_fit_keeps_card_round() -> None:
    big = "z" * (c.MESSAGE_MAX_BYTES - 64)
    thread = [HumanMessage(content=big, id=f"u{i}") for i in range(6)] + [HumanMessage(content="最后", id="last")]
    bundle = ctx.fit(ctx.build_bundle(thread, 0, model=None, card={"decision": "reject"}, base_context_ref=None))
    texts = [m[c.M_TEXT] for m in bundle[c.B_MESSAGES]]
    assert texts[-2] == "最后" and bundle[c.B_MESSAGES][-1][c.M_ROLE] == c.ROLE_CARD
    assert bundle[c.B_TRUNCATED] and bundle[c.B_TRUNCATION][c.T_DROPPED_MESSAGES] >= 3
    assert ctx._size(bundle) <= c.BUNDLE_MAX_BYTES


def _run(monkeypatch: Any, replies: list[Any], messages: list[Any] | None) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []

    async def fake_post(body: dict[str, Any]) -> Any:
        calls.append(body)
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    monkeypatch.setattr(ctx, "_post", fake_post)
    token = current_messages.set(messages)
    try:
        asyncio.run(ctx.capture("th1", "approve", intake_id="in1", metadata={"model_config": {"agent": "m"}}))
    finally:
        current_messages.reset(token)
    return calls


def test_capture_not_accepted_does_not_pack(monkeypatch: Any) -> None:
    calls = _run(monkeypatch, [{"accept": False, "state": "not_accepted"}], _thread())
    assert [b["mode"] for b in calls] == [c.MODE_PREPARE]
    assert calls[0]["action_ref"] == {"kind": "decide", "decision": "approve", "intake_id": "in1"}


def test_capture_stores_after_base(monkeypatch: Any) -> None:
    prepared = {"accept": True, "client_ref": "ref1", "base_context_ref": "ref0", "last_message_id": "a1"}
    calls = _run(monkeypatch, [prepared, {"state": "pending"}], _thread())
    store = calls[1]
    assert store["mode"] == c.MODE_STORE and store["client_ref"] == "ref1"
    assert store["bundle"][c.B_BASE_CONTEXT_REF] == "ref0"
    assert [m[c.M_ROLE] for m in store["bundle"][c.B_MESSAGES]] == [c.ROLE_USER]
    assert store["last_message_id"] == "#4"


def test_capture_without_messages_or_on_error_is_silent(monkeypatch: Any) -> None:
    assert _run(monkeypatch, [], None) == []
    assert len(_run(monkeypatch, [RuntimeError("down")], _thread())) == 1
