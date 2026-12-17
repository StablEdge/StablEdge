"""旧 @ 通知链路下线后的回归：带 `mention_users` 的请求照常解析，但一轮流式结束不发任何网络请求。"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import logging
import unittest
from collections.abc import AsyncIterator
from unittest.mock import AsyncMock, patch

import httpx

from app.agent.eventbus.testing import LcReplayMixin
from app.api.agent import stream_routes
from app.api.agent.contracts import MessageRequest
from app.api.agent.sse import SSE

_MENTIONS = ["colleague-a", "colleague-b"]


class _EmptyGraph(LcReplayMixin):
    def astream_events(self, _state: dict, *, config: dict, version: str) -> AsyncIterator[dict]:
        async def _iter() -> AsyncIterator[dict]:
            if False:
                yield {}

        return _iter()


def _quiet_logger() -> logging.Logger:
    log = logging.getLogger("test.mention.no-network")
    log.addHandler(logging.NullHandler())
    log.propagate = False
    return log


class MentionUsersNoNetworkTests(unittest.IsolatedAsyncioTestCase):
    def test_request_still_parses_mention_users(self) -> None:
        req = MessageRequest(thread_id="t1", content="hi", model_key="m", mention_users=_MENTIONS)
        self.assertEqual(req.mention_users, _MENTIONS)

    def test_notify_module_removed(self) -> None:
        self.assertIsNone(importlib.util.find_spec("app.notify"))

    async def test_stream_with_mentions_makes_no_network_call(self) -> None:
        req = MessageRequest(thread_id="t1", content="hi", model_key="m", mention_users=_MENTIONS)
        send = AsyncMock(side_effect=AssertionError("unexpected network call"))
        with (
            patch.object(httpx.AsyncClient, "send", send),
            patch("app.llm.cloud_http.cloud_client", side_effect=AssertionError("unexpected cloud_client")) as cc,
        ):
            frames = [
                f
                async for f in stream_routes._react_event_stream(
                    graph=_EmptyGraph(),
                    initial_state={},
                    config_dict={},
                    cancel_event=asyncio.Event(),
                    thread_id=req.thread_id,
                    mention_users=req.mention_users,
                    user_message_preview=req.content,
                    log=_quiet_logger(),
                )
            ]
        send.assert_not_called()
        cc.assert_not_called()
        last = json.loads(frames[-1][len("data: ") :].strip())
        self.assertEqual(last["type"], SSE.DONE)
