"""飞书历史补拉：请求参数、分页、错误分类、结果帧，以及补拉进行中插入实时事件。"""

import asyncio
import json
from typing import cast
from urllib.parse import parse_qs, urlsplit

import pytest

from connector_app import generated_inbound as wire
from connector_app.generated_backfill_request import ChannelBackfillRequest
from connector_app.generated_backfill_result import ChannelBackfillStatus
from connector_app.generated_inbound import ChannelInboundEvent
from connector_app.providers import lark_constants as lc
from connector_app.providers import lark_history
from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.lark import LarkAdapter
from connector_app.transport import InMemoryTransport, TransportResponse

TOKEN_OK = TransportResponse(200, {"code": 0, "tenant_access_token": "t-token", "expire": 7200})
BOT_OK = TransportResponse(200, {"code": 0, "bot": {"open_id": "ou-bot"}})
SINCE_MS = 1_730_600_000_999


def request(**overrides: object) -> ChannelBackfillRequest:
    base: dict[str, object] = {
        "schema_version": 1,
        "request_id": "bf-1",
        "account_id": "cli_app",
        "peer_id": "oc-1",
        "peer_type": "group",
        "since_ms": SINCE_MS,
        "max_pages": 3,
    }
    base.update(overrides)
    return cast(ChannelBackfillRequest, base)


def item(message_id: str, create_time: int, *, sender_id: str = "ou-9", id_type: str = "open_id") -> dict[str, object]:
    return {
        "message_id": message_id,
        "chat_id": "oc-1",
        "msg_type": "text",
        "body": {"content": json.dumps({"text": f"text {message_id}"})},
        "sender": {"id": sender_id, "id_type": id_type, "sender_type": "user" if id_type == "open_id" else "app"},
        "create_time": str(create_time),
        "deleted": False,
    }


def page(items: list[dict[str, object]], *, token: str | None = None) -> TransportResponse:
    data: dict[str, object] = {"items": items, "has_more": token is not None}
    if token is not None:
        data["page_token"] = token
    return TransportResponse(200, {"code": 0, "data": data})


def adapter(responses: list[TransportResponse]) -> tuple[LarkAdapter, InMemoryTransport]:
    transport = InMemoryTransport([TOKEN_OK, BOT_OK, *responses])
    lark = LarkAdapter(transport, "cli_app", "app-secret")
    assert asyncio.run(lark.load_bot_identity())
    return lark, transport


def history_queries(transport: InMemoryTransport) -> list[dict[str, list[str]]]:
    found = []
    for entry in transport.requests:
        url = urlsplit(str(entry["endpoint"]))
        if url.path.endswith(lc.PATH_MESSAGES) and entry["method"] == "GET":
            found.append(parse_qs(url.query))
    return found


def run(lark: LarkAdapter, req: ChannelBackfillRequest) -> tuple[dict[str, object], list[ChannelInboundEvent]]:
    emitted: list[ChannelInboundEvent] = []

    async def emit(event: ChannelInboundEvent) -> None:
        emitted.append(event)

    result = asyncio.run(lark.backfill(req, emit))
    return cast(dict[str, object], result), emitted


def test_the_page_endpoint_floors_since_and_keeps_every_parameter_but_the_token() -> None:
    first = parse_qs(urlsplit(lark_history.page_endpoint("oc-1", SINCE_MS, None)).query)
    second = parse_qs(urlsplit(lark_history.page_endpoint("oc-1", SINCE_MS, "tok-2")).query)
    assert first == {
        "container_id_type": ["chat"],
        "container_id": ["oc-1"],
        "start_time": [str(SINCE_MS // 1000)],
        "sort_type": ["ByCreateTimeAsc"],
        "page_size": ["50"],
    }
    assert second == {**first, "page_token": ["tok-2"]}


def test_pages_are_followed_and_every_event_is_marked_as_backfill() -> None:
    lark, transport = adapter(
        [
            page([item("om-1", SINCE_MS + 1), item("om-2", SINCE_MS + 2)], token="tok-2"),
            page([item("om-3", SINCE_MS + 3)]),
        ]
    )
    result, emitted = run(lark, request())
    assert [event["event_id"] for event in emitted] == ["lark:om-1", "lark:om-2", "lark:om-3"]
    assert all(wire.message_backfill(cast(dict[str, object], e["message"])) is True for e in emitted)
    assert all(e["peer"] == {"type": "group", "id": "oc-1"} for e in emitted)
    assert result["status"] == ChannelBackfillStatus.COMPLETED
    assert result["fetched_count"] == 3
    assert result["max_create_time_ms"] == SINCE_MS + 3
    assert result["request_id"] == "bf-1"
    queries = history_queries(transport)
    assert [q.get("page_token") for q in queries] == [None, ["tok-2"]]
    assert queries[0]["sort_type"] == queries[1]["sort_type"] == ["ByCreateTimeAsc"]


def test_our_own_messages_are_not_emitted_but_still_advance_the_high_water_mark() -> None:
    lark, _ = adapter([page([item("om-1", SINCE_MS + 1), item("om-self", SINCE_MS + 9, sender_id="ou-bot")])])
    result, emitted = run(lark, request())
    assert [e["event_id"] for e in emitted] == ["lark:om-1"]
    assert result["fetched_count"] == 1
    assert result["max_create_time_ms"] == SINCE_MS + 9


def test_our_own_app_id_in_the_list_shape_is_not_emitted_but_advances_the_mark() -> None:
    own = item("om-own", SINCE_MS + 9, sender_id="cli_app", id_type="app_id")
    lark, _ = adapter([page([item("om-1", SINCE_MS + 1), own])])
    result, emitted = run(lark, request())
    assert [e["event_id"] for e in emitted] == ["lark:om-1"]
    assert result["fetched_count"] == 1
    assert result["max_create_time_ms"] == SINCE_MS + 9


def test_our_own_app_id_is_dropped_on_both_paths_before_the_bot_identity_is_known() -> None:
    # 身份任务还没成功：没有 bot_open_id，只能靠 app_id 认出自己。
    lark = LarkAdapter(
        InMemoryTransport([TOKEN_OK, page([item("om-own", SINCE_MS + 9, sender_id="cli_app", id_type="app_id")])]),
        "cli_app",
        "app-secret",
    )
    assert lark.bot_open_id is None
    result, emitted = run(lark, request())
    assert emitted == []
    assert result["fetched_count"] == 0
    assert result["max_create_time_ms"] == SINCE_MS + 9
    live_payload = {
        "event": {
            "sender": {"sender_type": "app", "sender_id": {"app_id": "cli_app"}},
            "message": {
                "message_id": "om-own",
                "chat_id": "oc-1",
                "chat_type": "group",
                "message_type": "text",
                "content": json.dumps({"text": "self"}),
            },
        }
    }
    with pytest.raises(ProviderPayloadError):
        lark.normalize(live_payload, account_id="cli_app")


def test_an_empty_history_has_no_high_water_mark() -> None:
    lark, _ = adapter([page([])])
    result, emitted = run(lark, request())
    assert emitted == []
    assert result["status"] == ChannelBackfillStatus.COMPLETED
    assert "max_create_time_ms" not in result


def test_max_pages_is_capped_by_the_protocol_limit() -> None:
    endless = [page([item(f"om-{n}", SINCE_MS + n)], token=f"tok-{n}") for n in range(12)]
    lark, transport = adapter(endless)
    result, _ = run(lark, request(max_pages=99))
    assert len(history_queries(transport)) == 10
    assert result["status"] == ChannelBackfillStatus.COMPLETED


@pytest.mark.parametrize(
    ("response", "code", "retryable"),
    [
        (TransportResponse(400, {"code": 99_991_672}), lc.BACKFILL_SCOPE_MISSING, False),
        (TransportResponse(400, {"code": 230_027}), lc.BACKFILL_SCOPE_MISSING, False),
        (TransportResponse(400, {"code": 230_020}), lc.BACKFILL_RATE_LIMITED, True),
        (TransportResponse(400, {"code": 99_991_400}), lc.BACKFILL_RATE_LIMITED, True),
        (TransportResponse(429, {}), lc.BACKFILL_RATE_LIMITED, True),
        (TransportResponse(400, {"code": 231_203}), lc.BACKFILL_SECRET_CHAT, False),
        (TransportResponse(400, {"code": 230_002}), "CHANNEL_PROVIDER_LARK_BACKFILL_BOT_NOT_IN_CHAT", False),
        (TransportResponse(502, {}), lc.BACKFILL_FAILED, True),
        (TransportResponse(400, {"code": 1}), lc.BACKFILL_FAILED, False),
    ],
)
def test_platform_failures_map_to_their_own_codes(response: TransportResponse, code: str, retryable: bool) -> None:
    lark, _ = adapter([page([item("om-1", SINCE_MS + 1)], token="tok-2"), response])
    result, emitted = run(lark, request())
    assert result["status"] == ChannelBackfillStatus.FAILED
    assert result["error_code"] == code
    assert result["retryable"] is retryable
    # 失败前已上送的照样计数，宿主据 max_create_time_ms 判断能否局部推进。
    assert result["fetched_count"] == len(emitted) == 1
    assert result["max_create_time_ms"] == SINCE_MS + 1


def test_a_bot_outside_the_chat_gets_its_own_code_not_the_generic_failure() -> None:
    lark, _ = adapter([TransportResponse(400, {"code": 230_002, "msg": "The bot can not be outside the group."})])
    result, emitted = run(lark, request())
    assert emitted == []
    assert result["status"] == ChannelBackfillStatus.FAILED
    assert result["error_code"] == lc.BACKFILL_BOT_NOT_IN_CHAT == "CHANNEL_PROVIDER_LARK_BACKFILL_BOT_NOT_IN_CHAT"
    assert result["error_code"] != lc.BACKFILL_FAILED
    assert result["retryable"] is False
    assert result["fetched_count"] == 0
    assert "max_create_time_ms" not in result


def test_no_token_is_an_auth_failure() -> None:
    lark = LarkAdapter(InMemoryTransport([TransportResponse(401, {"code": 1})]), "cli_app", "app-secret")
    result, _ = run(lark, request())
    assert result["error_code"] == lc.AUTH_FAILED
    assert result["retryable"] is False


def test_a_live_event_mid_backfill_does_not_move_its_starting_point() -> None:
    lark, transport = adapter(
        [
            page([item("om-1", SINCE_MS + 1)], token="tok-2"),
            page([item("om-2", SINCE_MS + 2)]),
        ]
    )
    req = request()
    live_events: list[ChannelInboundEvent] = []
    emitted: list[ChannelInboundEvent] = []

    async def emit(event: ChannelInboundEvent) -> None:
        emitted.append(event)
        if len(emitted) == 1:
            # 实时消息在两页之间到达；它不得改动本次补拉的 since。
            live_payload = {
                "event": {
                    "sender": {"sender_type": "user", "sender_id": {"open_id": "ou-9"}},
                    "message": {
                        "message_id": "om-live",
                        "chat_id": "oc-1",
                        "chat_type": "group",
                        "message_type": "text",
                        "content": json.dumps({"text": "now"}),
                        "create_time": str(SINCE_MS + 10_000_000),
                    },
                }
            }
            live_events.append(lark.normalize(live_payload, account_id="cli_app"))

    asyncio.run(lark.backfill(req, emit))
    assert len(live_events) == 1
    assert wire.message_backfill(cast(dict[str, object], live_events[0]["message"])) is None
    queries = history_queries(transport)
    assert [q["start_time"] for q in queries] == [[str(SINCE_MS // 1000)]] * 2
    assert req["since_ms"] == SINCE_MS


def test_the_same_message_matches_on_the_live_and_backfill_paths() -> None:
    lark, _ = adapter([page([item("om-5", SINCE_MS + 5)])])
    _, emitted = run(lark, request())
    realtime = lark.normalize(
        {
            "event": {
                "sender": {"sender_type": "user", "sender_id": {"open_id": "ou-9"}},
                "message": {
                    "message_id": "om-5",
                    "chat_id": "oc-1",
                    "chat_type": "group",
                    "message_type": "text",
                    "content": json.dumps({"text": "text om-5"}),
                    "create_time": str(SINCE_MS + 5),
                },
            }
        },
        account_id="cli_app",
    )
    listed = emitted[0]
    assert listed["event_id"] == realtime["event_id"]
    assert listed["sender"] == realtime["sender"]
    for read in (wire.message_id, wire.message_create_time_ms, wire.message_mentioned):
        assert read(cast(dict[str, object], listed["message"])) == read(cast(dict[str, object], realtime["message"]))
