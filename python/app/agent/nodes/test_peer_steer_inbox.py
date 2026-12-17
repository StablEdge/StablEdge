"""跨对话插话在 background_inbox 检查点的注入：与来信轮同形的 foot、顺序、外发帧、不接插话的轮次。"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.agent import user_steer
from app.agent.generated_midround_delivery import MidRoundDeliveryOrigin
from app.agent.nodes import peer_steer_inbox, user_steer_inbox
from app.agent.nodes.background_inbox import make_background_inbox_node
from app.agent.prompts.definition import BODY_TAG, SEEN_STATE_KEY
from app.agent.prompts.definition_keys import FOOT_PEER_MESSAGE, HEAD_FROM
from app.agent.services.unattended_policy import current_unattended
from app.api.agent import cancel_state
from app.primitives.messages import HumanMessage
from app.runtime.context import current_stream_id, current_thread_id
from app.tools import delegate_background as bg
from app.tools.conversation_peer import PEER_FOOT_GUIDE

THREAD = "thread-peer-steer"
STREAM = "stream-peer-steer"
CLAIM = "psteer_1"
RENDERED = '<peer-message id="pm_1" from_thread_id="thread-a">停一下，方向不对</peer-message>'


def _view(body: str = "停一下，方向不对") -> dict[str, Any]:
    return {
        "id": "pm_1",
        "chain_id": "chain_1",
        "from_thread_id": "thread-a",
        "from_title": "维护者",
        "from_workspace_uuid": None,
        "to_thread_id": THREAD,
        "in_reply_to": None,
        "hop": 0,
        "body": body,
        "created_at_ms": 1,
    }


@pytest.fixture(autouse=True)
def _live_stream() -> Iterator[None]:
    user_steer.reset_for_tests()
    cancel_state._stream_cancel_events[STREAM] = asyncio.Event()
    cancel_state._stream_cancel_threads[THREAD] = STREAM
    tokens = (current_thread_id.set(THREAD), current_stream_id.set(STREAM))
    yield
    current_stream_id.reset(tokens[1])
    current_thread_id.reset(tokens[0])
    cancel_state._stream_cancel_events.pop(STREAM, None)
    cancel_state._stream_cancel_threads.pop(THREAD, None)
    user_steer.reset_for_tests()


class _Frames:
    def __init__(self) -> None:
        self.frames: list[dict[str, Any]] = []

    async def __call__(self, delivery: dict[str, Any], _config: Any) -> None:
        self.frames.append(dict(delivery))


def _post_peer(claim_id: str = CLAIM) -> user_steer.PostResult:
    return user_steer.post_peer(THREAD, claim_id, RENDERED, [_view()])


@pytest.mark.asyncio
async def test_peer_steer_is_injected_like_a_queued_peer_round() -> None:
    assert _post_peer().accepted
    frames = _Frames()
    with patch.object(peer_steer_inbox, "announce", frames):
        update = await make_background_inbox_node()({SEEN_STATE_KEY: {}})
    [message] = update["messages"]
    assert isinstance(message, HumanMessage)
    content = str(message.content)
    # 来信不是用户说的话：没有 body、不带 from=user，foot 与普通来信轮同一个键、同一段说明。
    assert f"<{BODY_TAG}>" not in content
    assert f"{HEAD_FROM}: user" not in content
    assert f"{FOOT_PEER_MESSAGE}:" in content
    assert PEER_FOOT_GUIDE in content and "停一下，方向不对" in content
    [frame] = frames.frames
    assert frame["delivery_id"] == CLAIM
    assert frame["system_origin"] == MidRoundDeliveryOrigin.PEER_MESSAGE.value
    assert frame["content"] == "停一下，方向不对"
    assert frame["model_content"] == content
    assert frame["worker_ids"] == []
    assert frame["peer_messages"] == [_view()]
    # 同一认领 id 重投：以 sidecar 为准，不会注入第二次。
    assert _post_peer().outcome == user_steer.OUTCOME_ALREADY_APPLIED


@pytest.mark.asyncio
async def test_order_is_system_results_then_peer_then_user() -> None:
    user_steer.post(THREAD, "s1", "用户的话")
    _post_peer()
    finished = [{"name": "r", "title": "查价", "status": bg.STATUS_DONE, "answer": "9 元", "worker_id": "w1"}]
    with (
        patch.object(bg, "take_finished", lambda _thread: finished),
        patch("app.agent.nodes.background_inbox.announce", _Frames()),
        patch.object(peer_steer_inbox, "announce", _Frames()),
        # 用户插话外发的是 AppliedSteer（不是送达帧），只需要它不真的发出去。
        patch.object(user_steer_inbox, "_announce", AsyncMock()),
    ):
        update = await make_background_inbox_node()({SEEN_STATE_KEY: {}})
    contents = [str(message.content) for message in update["messages"]]
    assert len(contents) == 3
    assert "9 元" in contents[0]
    assert "停一下" in contents[1]
    assert "用户的话" in contents[2]


@pytest.mark.asyncio
async def test_user_path_and_done_frame_never_see_peer_steers() -> None:
    _post_peer()
    user_steer.post(THREAD, "s1", "用户的话")
    assert [item.steer_id for item in user_steer.drain(THREAD, STREAM)] == ["s1"]
    assert [item.steer_id for item in user_steer.drain(THREAD, STREAM, user_steer.KIND_PEER)] == [CLAIM]
    _post_peer("psteer_2")
    user_steer.post(THREAD, "s2", "没来得及")
    # done 帧只把用户插话还给前端；peer 插话由 Host 按认领 id 放回队列。
    assert user_steer.close(THREAD, STREAM) == ["s2"]
    assert _post_peer("psteer_3").outcome == user_steer.OUTCOME_NOT_RUNNING


@pytest.mark.asyncio
@pytest.mark.parametrize("state", [{"team": {"id": "t"}}, {"surface": "remote"}])
async def test_team_and_remote_turns_leave_peer_steers_for_the_host(state: dict[str, Any]) -> None:
    _post_peer()
    update = await make_background_inbox_node()({SEEN_STATE_KEY: {}, **state})
    assert update == {}
    assert user_steer.close(THREAD, STREAM) == []
    assert user_steer.lookup_applied(THREAD, CLAIM) is None


@pytest.mark.asyncio
async def test_unattended_turns_do_not_take_peer_steers() -> None:
    _post_peer()
    token = current_unattended.set(True)
    try:
        update = await make_background_inbox_node()({SEEN_STATE_KEY: {}})
    finally:
        current_unattended.reset(token)
    assert update == {}


def test_post_peer_validates_its_input() -> None:
    assert user_steer.post_peer(THREAD, CLAIM, RENDERED, []).outcome == user_steer.ERR_EMPTY
    assert user_steer.post_peer(THREAD, CLAIM, "  ", [_view()]).outcome == user_steer.ERR_EMPTY
    too_long = "字" * (user_steer.PEER_STEER_MAX_CHARS + 1)
    assert user_steer.post_peer(THREAD, CLAIM, too_long, [_view()]).outcome == user_steer.ERR_TOO_LONG
    # 来信正文本身可以超过用户插话的上限（单条 16K + 标签）。
    long_ok = "字" * (user_steer.USER_STEER_MAX_CHARS + 1)
    assert user_steer.post_peer(THREAD, CLAIM, long_ok, [_view()]).accepted


def test_display_content_joins_letter_bodies() -> None:
    views = (_view("一"), _view("二"))
    assert peer_steer_inbox.display_content(views) == f"一{peer_steer_inbox.PEER_BODY_SEPARATOR}二"
