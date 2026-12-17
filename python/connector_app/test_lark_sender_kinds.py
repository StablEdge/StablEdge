"""飞书发送者种类的保守丢弃：匿名 / 未知发言不能派任务；自身消息在混合页里只丢自己。

- 匿名发言（``sender_type`` = ``anonymous`` / ``unknown``）不带 app_id，认不出来源：实时与补拉两条路径都按
  ``BOT_SENDER_UNMAPPED`` 丢弃，补拉时照样推进 ``max_create_time_ms``，不计入 ``fetched_count``。
- 身份未知（``/bot/v3/info`` 还没成功）时，同一页里本机器人的回执（按 app_id 认出）与用户消息混在一起：只上送
  用户消息，水位推进到最后一条（含被丢弃的那条），``fetched_count`` 只计用户消息。
"""

import asyncio
import json

import pytest

from connector_app.generated_inbound import ChannelInboundEvent
from connector_app.providers import lark_constants as lc
from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.lark import LarkAdapter
from connector_app.test_lark_history import SINCE_MS, TOKEN_OK, adapter, item, page, request, run
from connector_app.transport import InMemoryTransport

ANONYMOUS_KINDS = ["anonymous", "unknown"]


def live(sender: dict[str, object]) -> dict[str, object]:
    return {
        "event": {
            "sender": sender,
            "message": {
                "message_id": "om-anon",
                "chat_id": "oc-1",
                "chat_type": "group",
                "message_type": "text",
                "content": json.dumps({"text": "do something"}),
                "create_time": str(SINCE_MS + 5),
            },
        }
    }


def listed(message_id: str, create_time: int, sender: dict[str, object]) -> dict[str, object]:
    entry = item(message_id, create_time)
    entry["sender"] = sender
    return entry


@pytest.mark.parametrize("sender_type", ANONYMOUS_KINDS)
@pytest.mark.parametrize(
    "ids",
    [pytest.param({}, id="no-ids"), pytest.param({"open_id": "ou-9"}, id="with-open-id")],
)
def test_anonymous_live_messages_are_dropped_as_unmapped(sender_type: str, ids: dict[str, object]) -> None:
    lark, _ = adapter([])
    with pytest.raises(ProviderPayloadError) as raised:
        lark.normalize(live({"sender_type": sender_type, "sender_id": ids}), account_id="cli_app")
    assert str(raised.value) == lc.BOT_SENDER_UNMAPPED


@pytest.mark.parametrize("sender_type", ANONYMOUS_KINDS)
@pytest.mark.parametrize(
    "sender",
    [
        pytest.param({"id": "", "id_type": ""}, id="no-ids"),
        pytest.param({"id": "ou-9", "id_type": "open_id"}, id="with-open-id"),
    ],
)
def test_anonymous_backfill_messages_are_dropped_but_advance_the_mark(
    sender_type: str, sender: dict[str, object]
) -> None:
    anonymous = listed("om-anon", SINCE_MS + 9, {**sender, "sender_type": sender_type})
    lark, _ = adapter([page([item("om-1", SINCE_MS + 1), anonymous])])
    with pytest.raises(ProviderPayloadError) as raised:
        lark.normalize(anonymous, account_id="cli_app")
    assert str(raised.value) == lc.BOT_SENDER_UNMAPPED
    result, emitted = run(lark, request())
    assert [e["event_id"] for e in emitted] == ["lark:om-1"]
    assert result["fetched_count"] == 1
    assert result["max_create_time_ms"] == SINCE_MS + 9


def test_a_mixed_page_before_the_bot_identity_is_known_keeps_only_the_users() -> None:
    # 身份任务还没成功：没有 bot_open_id，本机器人的回执只能靠 app_id 认出。
    own_receipt = item("om-own", SINCE_MS + 5, sender_id="cli_app", id_type="app_id")
    last_own = item("om-own-2", SINCE_MS + 9, sender_id="cli_app", id_type="app_id")
    mixed = page([item("om-1", SINCE_MS + 1), own_receipt, item("om-2", SINCE_MS + 7), last_own])
    lark = LarkAdapter(InMemoryTransport([TOKEN_OK, mixed]), "cli_app", "app-secret")
    assert lark.bot_open_id is None
    emitted: list[ChannelInboundEvent] = []

    async def emit(event: ChannelInboundEvent) -> None:
        emitted.append(event)

    result = asyncio.run(lark.backfill(request(), emit))
    assert [e["event_id"] for e in emitted] == ["lark:om-1", "lark:om-2"]
    assert result["fetched_count"] == 2
    # 最后一条是被丢弃的自身回执，水位照样推进到它。
    assert result["max_create_time_ms"] == SINCE_MS + 9
