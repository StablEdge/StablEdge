"""ask_user 提问卡镜像进待确定表：写表、作答回写、失败不影响 ask_user、超时与不适用时不调用；
镜像只入队（O3）：弹卡不等记表，队列按先后顺序发送。"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any, TypedDict
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agent.runtime.builder import AgentGraphBuilder
from app.agent.runtime.compiled import AgentGraph
from app.agent.runtime.constants import END, GRAPH_ID_PRIMARY, START
from app.api.agent import stream_routes
from app.api.agent.sse import SSE
from app.runtime.context import current_thread_id, current_turn_id
from app.tools import ask_user_tool, card_mirror_queue, question_mirror
from app.tools.delegate_stream import consume_subagent_events
from app.tools.question_constants import QUESTION_ELIGIBLE_KEY

ELIGIBLE = {"metadata": {QUESTION_ELIGIBLE_KEY: True}}
# 与宿主 `security_proxy/question.py` 的真实响应同形（A 路 a8d9018c）。
RECORDED = {"ok": True, "recorded": True, "id": "tq_1", "no": 2, "master_thread_id": "thread-m"}
QUESTION = {"question": "发版吗？", "options": [{"label": "发"}, {"label": "不发"}]}


@pytest.fixture
def main_turn(monkeypatch):
    monkeypatch.setattr(card_mirror_queue, "QUESTION_CARD_ANSWERED_RETRY_DELAY_SECONDS", 0)
    thread = current_thread_id.set("thread-a")
    turn = current_turn_id.set("turn-assistant-7")
    yield
    current_turn_id.reset(turn)
    current_thread_id.reset(thread)


@pytest.fixture
def events(monkeypatch) -> list[dict[str, Any]]:
    captured: list[dict[str, Any]] = []

    async def capture(_name: str, payload: dict[str, Any], **_kwargs) -> None:
        captured.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture)
    return captured


def _proxy(**methods: Any) -> MagicMock:
    proxy = MagicMock(spec=[*methods])
    for name, value in methods.items():
        setattr(proxy, name, value)
    return proxy


class _State(TypedDict, total=False):
    answer: str


def _one_node_graph(node: Callable[..., Awaitable[dict[str, Any]]]) -> AgentGraph:
    builder = AgentGraphBuilder(_State, graph_id=GRAPH_ID_PRIMARY)
    builder.add_node("work", node).add_edge(START, "work").add_edge("work", END)
    return builder.compile()


async def _noop_emit(_name: str, _data: dict[str, Any]) -> None:
    return None


def _patched(proxy: MagicMock):
    return patch("app.tools.question_gateway._proxy", return_value=proxy)


async def _settle(events: list[dict[str, Any]]) -> None:
    for _ in range(20):
        if events:
            return
        await asyncio.sleep(0)


async def _ask_and_answer(events: list[dict[str, Any]], config: Any, selected: list[str]) -> str:
    task = asyncio.create_task(ask_user_tool.ask_user.coroutine(**QUESTION, config=config))
    await _settle(events)
    card = events[0]
    answer = {"answers": [{"question_id": card["questions"][0]["id"], "selected": selected, "free_text": ""}]}
    assert ask_user_tool.submit_answer(card["question_id"], json.dumps(answer))
    return await task


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_card_is_recorded_then_answer_written_back_in_order(events) -> None:
    order: list[str] = []
    ask = AsyncMock(side_effect=lambda payload: order.append("ask") or RECORDED)
    answered = AsyncMock(side_effect=lambda payload: order.append("answered") or {"ok": True, "ids": ["tq_1"]})
    with _patched(_proxy(question_ask=ask, question_card_answered=answered)):
        result = await _ask_and_answer(events, ELIGIBLE, ["发"])
        await card_mirror_queue.drain()
    card_id = events[0]["question_id"]
    assert order == ["ask", "answered"] and "发" in result
    ask.assert_awaited_once_with(
        {
            "title": "发版吗？",
            "options": ["发", "不发"],
            "via_card_id": card_id,
            "from_thread_id": "thread-a",
            "turn_id": "turn-assistant-7",
        }
    )
    answered.assert_awaited_once_with(
        {"via_card_id": card_id, "answer_text": "发", "answer_option": "发", "from_thread_id": "thread-a"}
    )


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
@pytest.mark.parametrize(
    "ask",
    [
        AsyncMock(side_effect=RuntimeError("gateway down")),
        AsyncMock(return_value={"ok": False, "error": {"code": "QUESTION_SCOPE_DENIED", "message": "x"}}),
        AsyncMock(return_value={"ok": True, "recorded": False, "code": "QUESTION_RATE_LIMITED", "message": "x"}),
    ],
)
async def test_mirror_failure_never_blocks_ask_user(events, ask: AsyncMock) -> None:
    answered = AsyncMock(side_effect=RuntimeError("still down"))
    with _patched(_proxy(question_ask=ask, question_card_answered=answered)):
        result = await _ask_and_answer(events, ELIGIBLE, ["不发"])
        await card_mirror_queue.drain()
    assert "不发" in result and len(events) == 1


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_missing_proxy_methods_are_ignored(events) -> None:
    with _patched(_proxy()):
        assert "发" in await _ask_and_answer(events, ELIGIBLE, ["发"])
        await card_mirror_queue.drain()


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
@pytest.mark.parametrize(
    "config",
    [None, {"metadata": {}}, {"metadata": {QUESTION_ELIGIBLE_KEY: True, "subagent_worker_id": "w-1"}}],
)
async def test_not_eligible_or_subagent_does_not_mirror(events, config: Any) -> None:
    ask = AsyncMock(return_value=RECORDED)
    answered = AsyncMock(return_value={"ok": True, "ids": []})
    with _patched(_proxy(question_ask=ask, question_card_answered=answered)):
        await _ask_and_answer(events, config, ["发"])
        await card_mirror_queue.drain()
    ask.assert_not_awaited()
    answered.assert_not_awaited()


@pytest.mark.asyncio
async def test_subagent_card_bubbled_to_parent_is_not_mirrored() -> None:
    """子代理的问题走 ask_main，不入表：它的 ask_user 卡冒泡成父对话的帧，也不镜像写表。"""
    metadata = {QUESTION_ELIGIBLE_KEY: True, "subagent_worker_id": "w-1", "parent_thread_id": "thread-p"}
    ask = AsyncMock(return_value=RECORDED)
    answered = AsyncMock(return_value={"ok": True, "ids": []})

    async def child(_state: dict[str, Any], config: dict[str, Any]) -> dict[str, Any]:
        answer = await ask_user_tool.ask_user.coroutine(question="用哪个？", options=[{"label": "A"}], config=config)
        return {"answer": answer}

    async def parent_tool(_state: dict[str, Any]) -> dict[str, Any]:
        # 同 delegate：子图经 consume_subagent_events 跑，custom 事件经子总线转到父总线。
        result = await consume_subagent_events(
            _one_node_graph(child), {}, {"metadata": metadata}, worker_id="w-1", emit=_noop_emit
        )
        return {"answer": str(result.get("answer") or "")}

    frames: list[dict[str, Any]] = []
    stream = stream_routes._react_event_stream(
        graph=_one_node_graph(parent_tool),
        initial_state={},
        config_dict={},
        cancel_event=asyncio.Event(),
        thread_id="thread-p",
        mention_users=None,
        user_message_preview="",
        log=logging.getLogger("test.question_mirror"),
    )
    with _patched(_proxy(question_ask=ask, question_card_answered=answered)):
        async for raw in stream:
            frame = json.loads(raw[len("data: ") :])
            frames.append(frame)
            if frame["type"] == SSE.ASK_USER_QUESTION:
                answer = {"answers": [{"question_id": "q1", "selected": ["A"], "free_text": ""}]}
                assert ask_user_tool.submit_answer(frame["question_id"], json.dumps(answer))
        await card_mirror_queue.drain()
    assert any(frame["type"] == SSE.ASK_USER_QUESTION for frame in frames)
    ask.assert_not_awaited()
    answered.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_timeout_leaves_record_open() -> None:
    answered = AsyncMock()
    with _patched(_proxy(question_card_answered=answered)):
        question_mirror.mirror_answered("card-1", None, [QUESTION], mirrored=True)
        await card_mirror_queue.drain()
    answered.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_card_pops_without_waiting_for_the_record(events) -> None:
    """O3：记表卡住时卡片照常弹出、作答照常返回；回写排在记表之后发出。"""
    gate = asyncio.Event()
    order: list[str] = []

    async def ask(_payload: dict[str, Any]) -> dict[str, Any]:
        await gate.wait()
        order.append("ask")
        return RECORDED

    answered = AsyncMock(side_effect=lambda payload: order.append("answered") or {"ok": True, "ids": []})
    with _patched(_proxy(question_ask=ask, question_card_answered=answered)):
        result = await _ask_and_answer(events, ELIGIBLE, ["发"])
        assert "发" in result and order == []
        gate.set()
        await card_mirror_queue.drain()
    assert order == ["ask", "answered"]


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_slow_gateway_is_cut_off(monkeypatch, events) -> None:
    monkeypatch.setattr(card_mirror_queue, "QUESTION_MIRROR_TIMEOUT_SECONDS", 0.01)

    async def hang(_payload: dict[str, Any]) -> dict[str, Any]:
        await asyncio.sleep(5)
        return RECORDED

    answered = AsyncMock(return_value={"ok": True, "ids": []})
    with _patched(_proxy(question_ask=hang, question_card_answered=answered)):
        assert question_mirror.mirror_ask("card-1", [QUESTION], ELIGIBLE) is True
        await card_mirror_queue.drain()
    answered.assert_not_awaited()


def test_credential_cards_are_not_mirrored() -> None:
    assert not question_mirror.mirror_enabled(ELIGIBLE, [{"question": "login", "input_kind": "credential"}])
    assert question_mirror.mirror_enabled(ELIGIBLE, [QUESTION])


def test_multi_question_card_payloads() -> None:
    questions = [{"id": "a", "question": "风格？"}, {"id": "b", "question": "期限？"}]
    payload = question_mirror.card_payload("card-1", questions)
    assert payload == {"title": "风格？", "via_card_id": "card-1", "body": "- 风格？\n- 期限？"}
    answer = json.dumps(
        {
            "answers": [
                {"question_id": "a", "selected": ["简洁"], "free_text": ""},
                {"question_id": "b", "selected": [], "free_text": "周五"},
            ]
        }
    )
    written = question_mirror.answer_payload("card-1", answer, questions)
    assert written == {"via_card_id": "card-1", "answer_text": "风格？: 简洁\n期限？: 周五"}
    assert question_mirror.answer_payload("card-1", "plain", questions)["answer_text"] == "plain"
