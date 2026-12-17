"""子代理 / Team 成员的提问卡：送到父对话、带来源、作答后唤醒子代理里的等待、超时与旧版一致。

三种场景各走真实链路：
- 前台子代理与 Team 成员：子图经 ``consume_subagent_events`` 跑在父图的工具里，``ask_user_question``
  由子总线按消费顺序转到父总线，经 ``stream_routes._react_event_stream`` 放行成父对话的帧；
- 后台子代理：子图跑在脱开本轮的 context 里（没有父出口），事件只能经 ``subtree_forwarder`` 改由
  delegate 外发；派它的那一轮已结束时进后台缓冲，由前端轮询取走。
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any, TypedDict
from unittest.mock import patch

import pytest

from app.agent.eventbus.testing import LcReplayMixin
from app.agent.runtime.builder import AgentGraphBuilder
from app.agent.runtime.compiled import AgentGraph
from app.agent.runtime.constants import END, GRAPH_ID_PRIMARY, START
from app.agent.services.card_timeouts import CARD_CATEGORY_ASK_USER
from app.api.agent import stream_routes
from app.api.agent.sse import SSE
from app.tools import ask_user_tool
from app.tools import delegate_background as bg
from app.tools import delegate_background_launch as bg_launch
from app.tools.ask_user_source import (
    QUESTION_SOURCE_KIND,
    QUESTION_SOURCE_NAME,
    QUESTION_SOURCE_WORKER_ID,
    SOURCE_KIND_SUBAGENT,
    SOURCE_KIND_TEAM_MEMBER,
)
from app.tools.delegate_stream import consume_subagent_events

PARENT_THREAD = "thread-parent"
WORKER = "call-worker-1"
SUBAGENT_NAME = "researcher"
MEMBER_NAME = "开发小王"
OPTION = "用已登录的浏览器"
ANSWER = json.dumps({"answers": [{"question_id": "q1", "selected": [OPTION], "free_text": ""}]})
SHORT_TIMEOUT_SECONDS = 0.05
WAIT_SECONDS = 2.0
TIMEOUT_REPLY_MARK = "用户未在规定时间内回答"

pytestmark = pytest.mark.asyncio

#: 与 ``delegate_run_config.graph_config`` / ``member_run.run_graph`` 写进子图 run 的键一致。
SUBAGENT_METADATA = {
    "subagent_worker_id": WORKER,
    "subagent_instance_id": "subagent-instance-1",
    "subagent_capability": "readonly",
    "subagent_name": SUBAGENT_NAME,
    "parent_thread_id": PARENT_THREAD,
}
MEMBER_METADATA = {
    "subagent_worker_id": WORKER,
    "subagent_instance_id": "subagent-team-abc",
    "subagent_capability": "operable",
    "subagent_name": MEMBER_NAME,
    "subagent_label": "team:dev",
    "parent_thread_id": PARENT_THREAD,
}


@pytest.fixture(autouse=True)
def _clean_registries():
    ask_user_tool._pending.clear()
    bg.reset_for_tests()
    yield
    ask_user_tool._pending.clear()
    bg.reset_for_tests()


class _State(TypedDict, total=False):
    answer: str


def _one_node_graph(work: Callable[[Any], Awaitable[str]]) -> AgentGraph:
    """只有一个节点的真实图：节点跑 ``work``，结果写进 ``answer``。"""

    async def _node(state: dict[str, Any]) -> dict[str, Any]:
        return {"answer": await work(state)}

    builder = AgentGraphBuilder(_State, graph_id=GRAPH_ID_PRIMARY)
    builder.add_node("work", _node).add_edge(START, "work").add_edge("work", END)
    return builder.compile()


async def _child_asks(_input: Any) -> str:
    """子代理里的一次 ask_user（浏览器登录态选择卡这类）。"""
    return await ask_user_tool.ask_user.coroutine(question="用哪个登录态？", options=[{"label": OPTION}])


def _recording_child(received: list[str]) -> AgentGraph:
    """后台子图：记下子代理里 ask_user 拿到的答复。"""

    async def _asks(value: Any) -> str:
        received.append(await _child_asks(value))
        return received[-1]

    return _one_node_graph(_asks)


def _child_graph(metadata: dict[str, Any], received: list[str]) -> Callable[[Any], Awaitable[str]]:
    """父图里的一个工具：在独立 task 里驱动子图（同 delegate / team_member），答复记进 ``received``。"""

    async def _tool(_input: Any) -> str:
        config: dict[str, Any] = {"metadata": metadata}
        child = _one_node_graph(_child_asks)
        task = asyncio.create_task(consume_subagent_events(child, {}, config, worker_id=WORKER, emit=_noop_emit))
        received.append(str((await task).get("answer") or ""))
        return received[-1]

    return _tool


def _quiet_log() -> logging.Logger:
    log = logging.getLogger("test.ask_user_subagent")
    log.addHandler(logging.NullHandler())
    log.propagate = False
    return log


def _react_stream(graph: Any) -> Any:
    return stream_routes._react_event_stream(
        graph=graph,
        initial_state={},
        config_dict={},
        cancel_event=asyncio.Event(),
        thread_id=PARENT_THREAD,
        mention_users=None,
        user_message_preview="",
        log=_quiet_log(),
    )


async def _parent_stream(tool: Callable[[Any], Awaitable[str]], on_question: Callable[[dict], None]) -> list[dict]:
    """跑父对话的流；收到提问卡帧时调用 ``on_question``（模拟用户在父对话里作答）。"""
    frames: list[dict] = []
    async for raw in _react_stream(_one_node_graph(tool)):
        frame = json.loads(raw[len("data: ") :])
        frames.append(frame)
        if frame["type"] == SSE.ASK_USER_QUESTION:
            on_question(frame)
    return frames


def _answer(frame: dict) -> None:
    assert ask_user_tool.submit_answer(frame["question_id"], ANSWER)


@pytest.mark.parametrize(
    ("metadata", "kind", "name"),
    [
        (SUBAGENT_METADATA, SOURCE_KIND_SUBAGENT, SUBAGENT_NAME),
        (MEMBER_METADATA, SOURCE_KIND_TEAM_MEMBER, MEMBER_NAME),
    ],
    ids=["foreground-subagent", "team-member"],
)
async def test_child_question_reaches_parent_with_source_and_answer_wakes_child(metadata, kind, name) -> None:
    received: list[str] = []
    frames = await _parent_stream(_child_graph(metadata, received), _answer)

    questions = [frame for frame in frames if frame["type"] == SSE.ASK_USER_QUESTION]
    assert len(questions) == 1
    card = questions[0]
    assert card[QUESTION_SOURCE_WORKER_ID] == WORKER
    assert card[QUESTION_SOURCE_NAME] == name
    assert card[QUESTION_SOURCE_KIND] == kind
    assert card["worker_id"] == WORKER
    assert card["options"] == [{"label": OPTION}]
    # 答案按 question_id 交回子代理里等着的那次 ask_user。
    assert received and OPTION in received[0]
    assert ask_user_tool._pending == {}


async def test_child_question_timeout_matches_plain_ask_user() -> None:
    received: list[str] = []
    questions: list[dict] = []
    with patch.object(ask_user_tool, "ANSWER_TIMEOUT_SECONDS", SHORT_TIMEOUT_SECONDS):
        await _parent_stream(_child_graph(SUBAGENT_METADATA, received), questions.append)

    assert len(questions) == 1
    assert questions[0]["timeout_category"] == CARD_CATEGORY_ASK_USER
    assert TIMEOUT_REPLY_MARK in received[0]
    # 超时后登记已撤：迟到的回答被拒（前端据 success:false 把卡片标为过期）。
    assert not ask_user_tool.submit_answer(questions[0]["question_id"], ANSWER)
    assert ask_user_tool.pending_questions(PARENT_THREAD) == 0


async def test_other_subtree_custom_events_stay_blocked() -> None:
    graph_events = [
        {
            "event": "on_custom_event",
            "name": "some_internal_event",
            "metadata": SUBAGENT_METADATA,
            "data": {"secret": "子树内部数据"},
        }
    ]

    class _Graph(LcReplayMixin):
        async def astream_events(self, _state, *, config, version):
            for event in graph_events:
                yield event

    frames = [frame async for frame in _react_stream(_Graph())]
    assert "子树内部数据" not in "".join(frames)


def _background_emit(spawn_key: str, captured: list[tuple[str, dict, str | None]]):
    """``SubagentRun.emit`` 的后台分支：派它的那一轮已结束时收进后台缓冲。"""

    async def _emit(event_name: str, data: dict, sse_type: str | None = None) -> None:
        captured.append((event_name, data, sse_type))
        bg_launch.route_event(True, spawn_key, PARENT_THREAD, event_name, data, sse_type)

    return _emit


async def _wait_for_buffered_question() -> dict:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + WAIT_SECONDS
    while loop.time() < deadline:
        events = bg.snapshot(PARENT_THREAD, 0)["events"]
        found = [event for event in events if event["type"] == SSE.ASK_USER_QUESTION]
        if found:
            return found[0]
        await asyncio.sleep(0.01)
    raise AssertionError("background question was not buffered for the parent thread")


async def _run_background_child(captured: list, received: list[str]) -> asyncio.Task:
    forward = bg_launch.subtree_forwarder(
        _background_emit("stream-ended", captured),
        {"worker_id": WORKER, "instance_thread_id": "subagent-instance-1", "role": "subagent"},
        SUBAGENT_METADATA,
    )
    child = _recording_child(received)
    config = {"metadata": SUBAGENT_METADATA}
    return asyncio.create_task(
        consume_subagent_events(child, {}, config, worker_id=WORKER, emit=_noop_emit, on_custom=forward)
    )


async def _noop_emit(_name: str, _data: dict, sse_type: str | None = None) -> None:
    return None


async def test_background_question_is_forwarded_to_parent_and_answer_wakes_child() -> None:
    captured: list = []
    received: list[str] = []
    task = await _run_background_child(captured, received)

    card = await _wait_for_buffered_question()
    assert card[QUESTION_SOURCE_WORKER_ID] == WORKER
    assert card[QUESTION_SOURCE_NAME] == SUBAGENT_NAME
    assert card[QUESTION_SOURCE_KIND] == SOURCE_KIND_SUBAGENT
    assert card["worker_id"] == WORKER
    assert captured[0][2] == SSE.ASK_USER_QUESTION
    assert ask_user_tool.submit_answer(card["question_id"], ANSWER)

    await asyncio.wait_for(task, WAIT_SECONDS)
    assert received and OPTION in received[0]
    assert ask_user_tool._pending == {}


async def test_background_question_timeout_then_late_answer_is_rejected() -> None:
    captured: list = []
    received: list[str] = []
    with patch.object(ask_user_tool, "ANSWER_TIMEOUT_SECONDS", SHORT_TIMEOUT_SECONDS):
        task = await _run_background_child(captured, received)
        card = await _wait_for_buffered_question()
        await asyncio.wait_for(task, WAIT_SECONDS)

    assert received and TIMEOUT_REPLY_MARK in received[0]
    # 子代理还在跑别的事时用户才点提交：sidecar 回 success:false，前端据此标过期。
    assert not ask_user_tool.submit_answer(card["question_id"], ANSWER)


async def test_background_forwarder_still_drops_unlisted_events() -> None:
    captured: list = []
    forward = bg_launch.subtree_forwarder(_background_emit("stream-ended", captured), {"worker_id": WORKER})
    await forward("some_internal_event", {"x": 1})
    assert captured == []
