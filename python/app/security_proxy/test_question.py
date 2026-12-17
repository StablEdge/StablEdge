"""问题表 proxy 方法：路由与宿主一致、请求体原样转发、业务拒绝不抛异常。"""

from __future__ import annotations

import json
import unittest
from unittest.mock import patch

import httpx

from app.security_proxy import RustSecurityProxy
from app.security_proxy.client import gateway_headers

from .routes import (
    _ROUTE_QUESTION_ASK,
    _ROUTE_QUESTION_CARD_ANSWERED,
    _ROUTE_QUESTION_CARD_MIRROR,
    _ROUTE_QUESTION_LIST,
    _ROUTE_QUESTION_RESOLVE,
)


class QuestionProxyTests(unittest.IsolatedAsyncioTestCase):
    def test_routes_match_the_host(self) -> None:
        self.assertEqual(_ROUTE_QUESTION_ASK, "/secure/question/ask")
        self.assertEqual(_ROUTE_QUESTION_LIST, "/secure/question/list")
        self.assertEqual(_ROUTE_QUESTION_RESOLVE, "/secure/question/resolve")
        self.assertEqual(_ROUTE_QUESTION_CARD_ANSWERED, "/secure/question/card_answered")
        self.assertEqual(_ROUTE_QUESTION_CARD_MIRROR, "/secure/question/card_mirror")

    async def test_methods_post_payload_and_return_the_host_body(self) -> None:
        seen: list[tuple[str, dict]] = []
        replies = {
            _ROUTE_QUESTION_ASK: {"ok": True, "id": "tq_1", "no": 1, "master_thread_id": "m"},
            _ROUTE_QUESTION_LIST: {"ok": True, "master_thread_id": "m", "questions": []},
            _ROUTE_QUESTION_RESOLVE: {
                "ok": False,
                "error": {"code": "QUESTION_NOT_OWNER", "message": "x", "retryable": False},
            },
            _ROUTE_QUESTION_CARD_ANSWERED: {"ok": True, "ids": []},
            _ROUTE_QUESTION_CARD_MIRROR: {"ok": True, "queued": True},
        }

        async def handler(request: httpx.Request) -> httpx.Response:
            self.assertEqual(request.headers["x-stabledge-plugin-token"], "test-token")
            seen.append((request.url.path, json.loads(request.content)))
            return httpx.Response(200, json=replies[request.url.path])

        def client() -> httpx.AsyncClient:
            return httpx.AsyncClient(transport=httpx.MockTransport(handler), headers=gateway_headers())

        proxy = RustSecurityProxy("http://127.0.0.1:12345")
        ask = {"from_thread_id": "s", "title": "t", "body": "b", "options": ["是"], "turn_id": "turn-1"}
        with (
            patch("app.security_proxy._loopback_client", side_effect=client),
            patch("app.security_proxy.config.plugin_broker_token", "test-token"),
        ):
            asked = await proxy.question_ask(ask)
            listed = await proxy.question_list({"from_thread_id": "s", "status": "all"})
            resolved = await proxy.question_resolve({"from_thread_id": "s", "id": "tq_9", "reason": "r"})
            card = {"from_thread_id": "s", "via_card_id": "card-1", "answer_text": "是"}
            answered = await proxy.question_card_answered(card)
            snapshot = {"from_thread_id": "s", "card_id": "c", "phase": 1, "card_kind": "confirm"}
            mirrored = await proxy.question_card_mirror(snapshot)

        self.assertEqual(asked, replies[_ROUTE_QUESTION_ASK])
        self.assertEqual(listed["master_thread_id"], "m")
        self.assertEqual(resolved["error"]["code"], "QUESTION_NOT_OWNER")
        self.assertEqual(answered, {"ok": True, "ids": []})
        self.assertEqual(mirrored, {"ok": True, "queued": True})
        self.assertEqual(
            [path for path, _ in seen],
            [
                _ROUTE_QUESTION_ASK,
                _ROUTE_QUESTION_LIST,
                _ROUTE_QUESTION_RESOLVE,
                _ROUTE_QUESTION_CARD_ANSWERED,
                _ROUTE_QUESTION_CARD_MIRROR,
            ],
        )
        self.assertEqual(seen[0][1], ask)
        self.assertEqual(seen[3][1], card)
        self.assertEqual(seen[4][1], snapshot)


if __name__ == "__main__":
    unittest.main()
