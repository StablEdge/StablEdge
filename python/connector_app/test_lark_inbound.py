"""飞书入站：mentioned、回复链字段、机器人发送者、两种平台形状同口径、诊断日志不泄露值。"""

import asyncio
import json
from pathlib import Path
from typing import cast

import pytest

from connector_app import generated_inbound as wire
from connector_app.providers import lark_constants as lc
from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.lark import LarkAdapter, _event_payload
from connector_app.providers.lark_diag import VERBOSE_ENV
from connector_app.transport import InMemoryTransport, TransportResponse

TOKEN_OK = TransportResponse(200, {"code": 0, "tenant_access_token": "t-token", "expire": 7200})
BOT_OPEN_ID = "ou-bot"
BOT_OK = TransportResponse(200, {"code": 0, "bot": {"open_id": BOT_OPEN_ID, "app_name": "StablEdge"}})
CREATE_TIME = "1730600000123"
SCHEMA = Path(__file__).resolve().parents[2] / "protocol" / "channel-v1" / "inbound-event.schema.json"


def live(
    message_id: str = "om-1",
    *,
    chat_type: str = "group",
    mentions: object = None,
    sender: dict[str, object] | None = None,
    extra: dict[str, object] | None = None,
) -> dict[str, object]:
    message: dict[str, object] = {
        "message_id": message_id,
        "chat_id": "oc-1",
        "chat_type": chat_type,
        "message_type": "text",
        "content": json.dumps({"text": "hello"}),
        "create_time": CREATE_TIME,
    }
    if mentions is not None:
        message["mentions"] = mentions
    message.update(extra or {})
    return {
        "event": {
            "sender": sender or {"sender_type": "user", "sender_id": {"open_id": "ou-9"}},
            "message": message,
        }
    }


def history_item(
    message_id: str = "om-1",
    *,
    sender: dict[str, object] | None = None,
    mentions: object = None,
) -> dict[str, object]:
    item: dict[str, object] = {
        "message_id": message_id,
        "chat_id": "oc-1",
        "msg_type": "text",
        "body": {"content": json.dumps({"text": "hello"})},
        "sender": sender or {"id": "ou-9", "id_type": "open_id", "sender_type": "user"},
        "create_time": CREATE_TIME,
        "deleted": False,
    }
    if mentions is not None:
        item["mentions"] = mentions
    return item


def lark_with_bot(*, known: bool = True) -> LarkAdapter:
    responses = [TOKEN_OK, BOT_OK] if known else [TransportResponse(400, {"code": 99_991_672})]
    lark = LarkAdapter(InMemoryTransport(responses), "cli_app", "app-secret")
    assert asyncio.run(lark.load_bot_identity()) is known
    return lark


def message_of(event: object) -> dict[str, object]:
    return cast(dict[str, object], cast(dict[str, object], event)["message"])


AT_BOT_OBJECT = [{"key": "@_user_1", "id": {"open_id": BOT_OPEN_ID}, "name": "StablEdge"}]
AT_OTHER_OBJECT = [{"key": "@_user_1", "id": {"open_id": "ou-someone"}, "name": "张三"}]


def test_a_group_message_that_mentions_the_bot_says_so() -> None:
    event = lark_with_bot().normalize(live(mentions=AT_BOT_OBJECT), account_id="cli_app")
    assert wire.message_mentioned(message_of(event)) is True


def test_a_group_message_without_a_mention_carries_an_explicit_false() -> None:
    lark = lark_with_bot()
    assert wire.message_mentioned(message_of(lark.normalize(live(), account_id="cli_app"))) is False
    other = lark.normalize(live(mentions=AT_OTHER_OBJECT), account_id="cli_app")
    assert wire.message_mentioned(message_of(other)) is False


def test_mentioned_is_left_out_when_the_bot_identity_is_unknown() -> None:
    # 取不到机器人 open_id 时不猜：不带字段，宿主对 reports_mention 的 provider 失败关闭。
    event = lark_with_bot(known=False).normalize(live(mentions=AT_BOT_OBJECT), account_id="cli_app")
    assert wire.MESSAGE_MENTIONED_FIELD not in message_of(event)


def test_a_direct_message_never_carries_mentioned() -> None:
    event = lark_with_bot().normalize(live(chat_type="p2p", mentions=AT_BOT_OBJECT), account_id="cli_app")
    assert wire.MESSAGE_MENTIONED_FIELD not in message_of(event)


def test_mentions_given_as_plain_string_ids_are_understood() -> None:
    lark = lark_with_bot()
    string_ids = [{"key": "@_user_1", "id": BOT_OPEN_ID, "id_type": "open_id"}]
    assert wire.message_mentioned(message_of(lark.normalize(live(mentions=string_ids), account_id="cli_app")))
    # 别的 id 类型下的同一个字符串不是 open_id，不能误判成 @ 了本机器人。
    wrong_type = [{"key": "@_user_1", "id": BOT_OPEN_ID, "id_type": "user_id"}]
    assert wire.message_mentioned(message_of(lark.normalize(live(mentions=wrong_type), account_id="cli_app"))) is False


def test_mentioning_everyone_is_not_mentioning_the_bot() -> None:
    # @所有人只带 key、没有 open_id：不能当成 @ 了本机器人，否则群里一句通知就触发远端对话。
    lark = lark_with_bot()
    at_all = [{"key": "@_all"}]
    realtime = lark.normalize(live(mentions=at_all), account_id="cli_app")
    assert wire.message_mentioned(message_of(realtime)) is False
    listed = lark._normalize(history_item(mentions=at_all), account_id="cli_app", peer_type="group")
    assert wire.message_mentioned(message_of(listed)) is False


def test_a_quoted_reply_in_a_dm_keeps_one_conversation() -> None:
    # 引用回复带 root_id；若进了 peer.thread，宿主会把同一个私聊拆成新对话。
    extra = {"root_id": "om-root", "parent_id": "om-parent"}
    event = lark_with_bot().normalize(live(chat_type="p2p", extra=extra), account_id="cli_app")
    assert event["peer"] == {"type": "dm", "id": "oc-1"}
    assert "thread" not in event["peer"]
    message = message_of(event)
    assert wire.message_root_id(message) == "om-root"
    assert wire.message_parent_id(message) == "om-parent"
    assert wire.message_thread_id(message) is None


def test_thread_and_timing_fields_are_carried_through_accessors() -> None:
    event = lark_with_bot().normalize(live(extra={"thread_id": "omt-1"}), account_id="cli_app")
    message = message_of(event)
    assert wire.message_id(message) == "om-1"
    assert wire.message_create_time_ms(message) == int(CREATE_TIME)
    assert wire.message_thread_id(message) == "omt-1"
    assert wire.message_backfill(message) is None
    assert wire.reply_target_message_id(event["reply_target"]) == "om-1"
    assert wire.sender_is_bot(event["sender"]) is None


def test_another_bot_is_forwarded_with_its_app_id_as_actor() -> None:
    lark = lark_with_bot()
    sender = {"sender_type": "app", "sender_id": {"app_id": "cli_ci"}}
    event = lark.normalize(live(sender=sender), account_id="cli_app")
    assert event["sender"]["id"] == "cli_ci"
    assert wire.sender_is_bot(event["sender"]) is True


@pytest.mark.parametrize(
    "sender",
    [
        {"sender_type": "app", "sender_id": {"app_id": "cli_app"}},
        {"sender_type": "user", "sender_id": {"open_id": BOT_OPEN_ID}},
        # 认不出是哪个应用：可能就是本机器人，宁可丢。
        {"sender_type": "app", "sender_id": {"open_id": "ou-unknown"}},
    ],
)
def test_messages_that_may_be_our_own_are_dropped(sender: dict[str, object]) -> None:
    with pytest.raises(ProviderPayloadError):
        lark_with_bot().normalize(live(sender=sender), account_id="cli_app")


def test_live_and_history_shapes_agree_on_identity_fields() -> None:
    lark = lark_with_bot()
    realtime = lark.normalize(live("om-7", mentions=AT_BOT_OBJECT), account_id="cli_app")
    string_ids = [{"key": "@_user_1", "id": BOT_OPEN_ID, "id_type": "open_id"}]
    listed = lark._normalize(history_item("om-7", mentions=string_ids), account_id="cli_app", peer_type="group")
    assert realtime["event_id"] == listed["event_id"] == "lark:om-7"
    assert realtime["sender"] == listed["sender"]
    assert realtime["peer"] == listed["peer"]
    for read in (wire.message_id, wire.message_create_time_ms, wire.message_mentioned):
        assert read(message_of(realtime)) == read(message_of(listed))


def test_a_bot_sender_has_the_same_actor_on_both_paths() -> None:
    lark = lark_with_bot()
    realtime = lark.normalize(
        live("om-8", sender={"sender_type": "app", "sender_id": {"app_id": "cli_ci"}}), account_id="cli_app"
    )
    listed = lark._normalize(
        history_item("om-8", sender={"id": "cli_ci", "id_type": "app_id", "sender_type": "app"}),
        account_id="cli_app",
        peer_type="group",
    )
    assert realtime["sender"] == listed["sender"] == {"id": "cli_ci", "is_bot": True}


def test_a_deleted_history_item_is_dropped() -> None:
    item = history_item()
    item["deleted"] = True
    with pytest.raises(ProviderPayloadError):
        lark_with_bot()._normalize(item, account_id="cli_app", peer_type="group")


def test_a_legacy_event_without_any_new_field_stays_valid() -> None:
    # 旧形状：没有 sender_type / create_time / mentions，机器人身份也还没取到。
    legacy = {
        "event": {
            "sender": {"sender_id": {"open_id": "ou-9"}},
            "message": {
                "message_id": "om-1",
                "chat_id": "oc-1",
                "chat_type": "group",
                "message_type": "text",
                "content": json.dumps({"text": "hi"}),
            },
        }
    }
    lark = LarkAdapter(InMemoryTransport(), "cli_app", "app-secret")
    event = lark.normalize(legacy, account_id="cli_app")
    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    assert set(schema["required"]) <= set(event)
    assert set(event) <= set(schema["properties"])
    message = message_of(event)
    for read in (wire.message_create_time_ms, wire.message_root_id, wire.message_mentioned, wire.message_backfill):
        assert read(message) is None
    # 子字段从不进 required：缺了它们的旧事件对宿主仍然合法。
    for name in ("sender", "message", "reply_target"):
        assert "required" not in schema["properties"][name]


def test_verbose_diagnostics_show_structure_but_never_values(monkeypatch, capsys) -> None:
    monkeypatch.setenv(VERBOSE_ENV, "1")
    lark = lark_with_bot()
    capsys.readouterr()
    secret_sender = {"sender_type": "user", "sender_id": {"open_id": "ou-secret-person", "union_id": "on-secret"}}
    mentions = [{"key": "@_user_1", "id": {"open_id": "ou-secret-mention"}, "name": "机密姓名"}]
    lark.normalize(
        live("om-secret-id", sender=secret_sender, mentions=mentions, extra={"content": '{"text":"机密正文"}'}),
        account_id="cli_app",
    )
    logged = capsys.readouterr().err
    assert "inbound shape" in logged
    assert "sender_id" in logged and "open_id" in logged
    for value in (
        "ou-secret-person",
        "on-secret",
        "ou-secret-mention",
        "机密姓名",
        "机密正文",
        "om-secret-id",
        BOT_OPEN_ID,
    ):
        assert value not in logged


def test_without_verbose_nothing_about_the_shape_is_logged(monkeypatch, capsys) -> None:
    monkeypatch.delenv(VERBOSE_ENV, raising=False)
    lark_with_bot().normalize(live(mentions=AT_BOT_OBJECT), account_id="cli_app")
    assert "inbound shape" not in capsys.readouterr().err


class _Obj:
    def __init__(self, **values: object) -> None:
        self.__dict__.update(values)


def test_the_sdk_event_conversion_keeps_the_new_fields() -> None:
    mention = _Obj(key="@_user_1", id=_Obj(open_id=BOT_OPEN_ID, user_id=None, union_id=None))
    message = _Obj(
        message_id="om-1",
        root_id="om-root",
        parent_id="om-parent",
        thread_id="omt-1",
        create_time=CREATE_TIME,
        chat_id="oc-1",
        chat_type="group",
        message_type="text",
        content=json.dumps({"text": "hi"}),
        mentions=[mention],
    )
    sender = _Obj(sender_type="user", sender_id=_Obj(open_id="ou-9", user_id=None, union_id=None))
    payload = _event_payload(_Obj(event=_Obj(message=message, sender=sender)))
    assert payload is not None
    event = lark_with_bot().normalize(payload, account_id="cli_app")
    body = message_of(event)
    assert wire.message_mentioned(body) is True
    assert wire.message_root_id(body) == "om-root"
    assert wire.message_create_time_ms(body) == int(CREATE_TIME)


def test_bot_identity_is_read_from_either_place_and_failure_keeps_it_unknown() -> None:
    nested = TransportResponse(200, {"code": 0, "data": {"bot": {"open_id": "ou-nested"}}})
    lark = LarkAdapter(InMemoryTransport([TOKEN_OK, nested]), "cli_app", "app-secret")
    assert asyncio.run(lark.load_bot_identity()) is True
    assert lark.bot_open_id == "ou-nested"
    refused = LarkAdapter(
        InMemoryTransport([TOKEN_OK, TransportResponse(200, {"code": 99_991_672})]), "cli_app", "app-secret"
    )
    assert asyncio.run(refused.load_bot_identity()) is False
    assert refused.bot_open_id is None
    endpoint = str(cast(InMemoryTransport, refused._transport).requests[-1]["endpoint"])
    assert endpoint.endswith(lc.PATH_BOT_INFO)
