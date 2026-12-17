"""后台结论唤醒轮：system_origin 让 content 进 foot，不产生 body。"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.agent.nodes.system_message import FOOT_SUBAGENT_RESULTS
from app.agent.prompts.definition_keys import FOOT_PLUGIN_RESUME, FOOT_QUESTION_ANSWERS
from app.api.agent.contracts import QUESTION_ANSWERS_MAX, SYSTEM_ORIGIN_QUESTION_ANSWER
from app.api.agent.invocation import prepare_invocation
from app.api.agent.test_invocation_cache_boundary import (  # noqa: F401 - autouse fixture
    MessageRequest,
    _isolate_prepare_invocation,
)

BODY_OPEN = "<definition-body>"
FOOT_OPEN = "<definition-foot>"
WAKE_TEXT = "【后台子代理结论送达】\n定价是 9 元"
ANSWER_REF = {
    "id": "tq_1",
    "no": "Q-6",
    "from": "master_agent",
    "source_thread_id": "thread-s",
    "source_turn_id": "turn-1",
    "text": "用哪个数据库？",
}


@pytest.mark.asyncio
async def test_subagent_results_wake_is_a_system_message_without_body() -> None:
    invocation = await prepare_invocation(
        MessageRequest(thread_id="thread-wake", content=WAKE_TEXT, system_origin=FOOT_SUBAGENT_RESULTS)
    )

    content = invocation.effective_content
    assert invocation.messages[-1].content == content
    assert BODY_OPEN not in content
    foot = content.split(FOOT_OPEN, 1)[1]
    assert f"{FOOT_SUBAGENT_RESULTS}:" in foot
    assert "定价是 9 元" in foot


@pytest.mark.asyncio
async def test_plugin_resume_turn_is_a_system_message_without_body() -> None:
    resume_text = "用户在对话里点了「继续」，插件已恢复执行（第 3 步），当前动作 pc.click。请接着完成暂停前的任务。"
    invocation = await prepare_invocation(
        MessageRequest(thread_id="thread-resume", content=resume_text, system_origin=FOOT_PLUGIN_RESUME)
    )

    content = invocation.effective_content
    assert BODY_OPEN not in content
    foot = content.split(FOOT_OPEN, 1)[1]
    assert f"{FOOT_PLUGIN_RESUME}:" in foot
    assert "pc.click" in foot


@pytest.mark.asyncio
async def test_plain_message_still_has_body() -> None:
    invocation = await prepare_invocation(MessageRequest(thread_id="thread-plain", content="继续"))

    assert f"{BODY_OPEN}\n继续\n" in invocation.effective_content
    assert f"{FOOT_QUESTION_ANSWERS}:" not in invocation.effective_content


@pytest.mark.asyncio
async def test_question_answer_turn_keeps_body_and_writes_refs_into_foot() -> None:
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread-qa",
            content="Q-6：用 SQLite",
            system_origin=SYSTEM_ORIGIN_QUESTION_ANSWER,
            question_answers=[ANSWER_REF],
        )
    )

    content = invocation.effective_content
    assert f"{BODY_OPEN}\nQ-6：用 SQLite\n" in content
    foot = content.split(FOOT_OPEN, 1)[1]
    assert f"{FOOT_QUESTION_ANSWERS}:" in foot
    # 宿主仍上报存储值 master_agent，模型看到的是 lead_agent。
    assert 'id="tq_1" no="Q-6" from="lead_agent"' in foot
    assert "master_agent" not in foot
    assert "用哪个数据库？" in foot


@pytest.mark.asyncio
async def test_question_answer_from_co_conversation_is_written_as_co_agent() -> None:
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread-qa-co",
            content="Q-6：用 SQLite",
            system_origin=SYSTEM_ORIGIN_QUESTION_ANSWER,
            question_answers=[{**ANSWER_REF, "from": "slave_agent"}],
        )
    )

    foot = invocation.effective_content.split(FOOT_OPEN, 1)[1]
    # 宿主仍上报存储值 slave_agent，模型看到的是 co_agent。
    assert 'id="tq_1" no="Q-6" from="co_agent"' in foot
    assert "slave_agent" not in foot


@pytest.mark.parametrize(
    ("origin", "refs", "content"),
    [
        (None, [ANSWER_REF], "回答"),
        ("peer_message", [ANSWER_REF], "回答"),
        (FOOT_PLUGIN_RESUME, [ANSWER_REF], "回答"),
        (SYSTEM_ORIGIN_QUESTION_ANSWER, None, "回答"),
        (SYSTEM_ORIGIN_QUESTION_ANSWER, [], "回答"),
        (SYSTEM_ORIGIN_QUESTION_ANSWER, [ANSWER_REF], "  "),
        (SYSTEM_ORIGIN_QUESTION_ANSWER, [ANSWER_REF] * (QUESTION_ANSWERS_MAX + 1), "回答"),
    ],
)
def test_question_answers_must_match_the_origin(origin: str | None, refs: list | None, content: str) -> None:
    with pytest.raises(ValidationError):
        MessageRequest(thread_id="t", content=content, system_origin=origin, question_answers=refs)


def test_question_answer_ref_rejects_unknown_fields() -> None:
    with pytest.raises(ValidationError):
        MessageRequest(
            thread_id="t",
            content="回答",
            system_origin=SYSTEM_ORIGIN_QUESTION_ANSWER,
            question_answers=[{**ANSWER_REF, "extra": 1}],
        )
