"""提问卡的 frontend_unsupported 标记：模型收到「前端处理不了」的说明，而不是「用户拒绝」。"""

from __future__ import annotations

import asyncio
import json

import pytest

from app.tools import ask_user_tool
from app.tools.ack_unsupported import (
    FRONTEND_UNSUPPORTED,
    UNSUPPORTED_NOTICE,
    accepting,
    card_marker,
    is_marked,
    notice,
    reply_if_marked,
)


async def _ask_credential(monkeypatch, answer: dict) -> tuple[bool, asyncio.Task]:
    events: list[dict] = []

    async def capture_event(_name: str, payload: dict, **_kwargs: object) -> None:
        events.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    task = asyncio.create_task(ask_user_tool.ask_user.coroutine(input_kind="credential", domain="example.com"))
    await asyncio.sleep(0)
    accepted = ask_user_tool.submit_answer(events[0]["question_id"], json.dumps(answer))
    return accepted, task


@pytest.mark.asyncio
async def test_marked_credential_card_tells_the_model_it_is_not_a_refusal(monkeypatch) -> None:
    accepted, task = await _ask_credential(
        monkeypatch, {"answers": [{"question_id": "credential", "selected": [FRONTEND_UNSUPPORTED]}]}
    )
    assert accepted
    result = json.loads(await task)
    assert result["status"] == FRONTEND_UNSUPPORTED
    assert result["message"] == UNSUPPORTED_NOTICE
    assert "拒绝提供" not in json.dumps(result, ensure_ascii=False)


@pytest.mark.asyncio
async def test_free_text_only_credential_answer_is_still_rejected(monkeypatch) -> None:
    accepted, task = await _ask_credential(
        monkeypatch, {"answers": [{"question_id": "credential", "selected": [], "free_text": "处理不了"}]}
    )
    assert not accepted
    assert not task.done()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


@pytest.mark.asyncio
async def test_marked_plain_question_gets_the_notice(monkeypatch) -> None:
    events: list[dict] = []

    async def capture_event(_name: str, payload: dict, **_kwargs: object) -> None:
        events.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    task = asyncio.create_task(ask_user_tool.ask_user.coroutine(question="选哪个？", options=[{"label": "A"}]))
    await asyncio.sleep(0)
    answer = {"answers": [{"question_id": "q1", "selected": [FRONTEND_UNSUPPORTED], "free_text": ""}]}
    assert ask_user_tool.submit_answer(events[0]["question_id"], json.dumps(answer))
    result = json.loads(await task)
    assert result == {"status": FRONTEND_UNSUPPORTED, "message": UNSUPPORTED_NOTICE, "questions": ["选哪个？"]}


def test_unmarked_answers_are_formatted_as_before() -> None:
    questions = [{"id": "q1", "question": "选哪个？", "options": [], "allow_multiple": False}]
    answer = json.dumps({"answers": [{"question_id": "q1", "selected": [], "free_text": "都行"}]})
    assert notice(answer, questions) is None
    assert notice("纯文本回答", questions) is None
    formatted = json.loads(ask_user_tool._format_answer_for_agent(answer, questions))
    assert formatted["answers"][0]["free_text"] == "都行"


def test_reply_if_marked_only_answers_marked_cards() -> None:
    marked = json.dumps({"answers": [{"question_id": "c", "selected": [FRONTEND_UNSUPPORTED]}]})
    unmarked = json.dumps({"answers": [{"question_id": "c", "selected": ["share_cancelled"]}]})
    assert is_marked(marked) and not is_marked(unmarked) and not is_marked(None)
    assert reply_if_marked(None, card="c") is None
    assert reply_if_marked(unmarked, card="c") is None
    assert json.loads(reply_if_marked(marked, card="c") or "") == {
        "status": FRONTEND_UNSUPPORTED,
        "message": UNSUPPORTED_NOTICE,
        "card": "c",
    }


def test_card_marker_reads_the_single_ack_card() -> None:
    """只认确认标记的单题卡：超时 None，带标记得标记，否则取该题选中的第一个标记，没有时为空串。"""
    marked = json.dumps({"answers": [{"question_id": "secret_env", "selected": [FRONTEND_UNSUPPORTED]}]})
    saved = json.dumps({"answers": [{"question_id": "secret_env", "selected": ["secret_env_saved"]}]})
    other = json.dumps({"answers": [{"question_id": "other", "selected": ["secret_env_saved"]}]})
    assert card_marker(None, "secret_env") is None
    assert card_marker(marked, "secret_env") == FRONTEND_UNSUPPORTED
    assert card_marker(saved, "secret_env") == "secret_env_saved"
    assert card_marker(other, "secret_env") == ""
    assert card_marker("不是 JSON", "secret_env") == ""


def test_ack_only_cards_also_accept_the_marker() -> None:
    assert accepting(None) is None
    assert accepting(frozenset({"credential_saved"})) == frozenset({"credential_saved", FRONTEND_UNSUPPORTED})
