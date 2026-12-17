"""飞书入站：两种平台形状 → 一份规范字段 → channel-v1 入站事件。

飞书有两处会给我们一条消息，形状不一样：

* **实时事件**（``im.message.receive_v1``，SDK 长连接推来，经 :func:`event_payload` 转成字典）：
  ``{"sender": {"sender_id": {"open_id": ...}, "sender_type": ...}, "message": {"message_type",
  "content", "mentions": [{"id": {"open_id": ...}}], ...}}``；
* **会话历史列表接口**（``GET /im/v1/messages``，补拉用）的 ``items[]``：
  ``{"sender": {"id": ..., "id_type": "open_id" | "app_id", "sender_type": ...}, "msg_type",
  "body": {"content"}, "mentions": [{"id": "ou_...", "id_type": "open_id"}], ...}``。

两条路径必须对同一条消息算出同样的 ``event_id`` / ``message.id`` / ``create_time_ms`` / actor，
宿主才能去重；所以两种形状先各自摊平成 :class:`LarkMessage`，之后只有一份组装逻辑。

机器人发送者（``sender_type == "app"``）按两种写法读：实时事件的 ``sender_id.app_id``（SDK 的
typed 模型会丢掉它，:mod:`lark_ws` 在 typed 之前从原始 JSON 补回；形状仍待实测），或列表接口的
``id_type == "app_id"``。都读不到时不猜，按"可能是本机器人"丢弃（自问自答的死循环比漏一条别的机器人消息代价大），并在
verbose 诊断里留下结构（:mod:`lark_diag`）。
"""

from dataclasses import dataclass, field

from connector_app import generated_inbound as wire
from connector_app.generated_inbound import ChannelInboundEvent, ChannelProvider
from connector_app.providers import lark_constants as lc
from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.lark_diag import log_inbound_shape
from connector_app.providers.lark_message import message_body

ORIGIN_EVENT = "event"
ORIGIN_HISTORY = "history"


@dataclass(frozen=True)
class LarkSender:
    sender_type: str | None
    open_id: str | None = None
    app_id: str | None = None
    user_id: str | None = None
    union_id: str | None = None


@dataclass(frozen=True)
class LarkMessage:
    """两种平台形状摊平后的同一份字段。"""

    message_id: str
    chat_id: str
    chat_type: str | None
    message_type: object
    content: object
    sender: LarkSender
    #: 每条 @ 的 open_id（两种 id 形状都已摊平）；没 @ 任何人时为空。
    mentioned_open_ids: tuple[str, ...] = ()
    root_id: str | None = None
    parent_id: str | None = None
    thread_id: str | None = None
    create_time_ms: int | None = None
    deleted: bool = False
    raw_sender: object = None
    raw_mentions: object = field(default=None)


def _text(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def parse_ms(value: object) -> int | None:
    """飞书的时间戳是毫秒**字符串**；数字也认。"""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.isdigit():
        return int(value)
    return None


def _mention_open_ids(mentions: object) -> tuple[str, ...]:
    """``mentions[].id`` 在实时事件里是 ``{open_id: ...}``，在列表接口里是字符串（配 ``id_type``）。"""
    if not isinstance(mentions, list):
        return ()
    found: list[str] = []
    for item in mentions:
        if not isinstance(item, dict):
            continue
        ident = item.get("id")
        if isinstance(ident, dict):
            open_id = _text(ident.get(lc.ID_TYPE_OPEN))
        elif item.get("id_type") in (None, lc.ID_TYPE_OPEN):
            open_id = _text(ident)
        else:
            open_id = None
        if open_id is not None:
            found.append(open_id)
    return tuple(found)


def _event_sender(sender: dict[str, object]) -> LarkSender:
    ids = sender.get("sender_id")
    ids = ids if isinstance(ids, dict) else {}
    sender_type = sender.get("sender_type")
    return LarkSender(
        sender_type=sender_type if isinstance(sender_type, str) else None,
        open_id=_text(ids.get("open_id")),
        # 实时路径由 lark_ws 从原始 JSON 补回（见模块头注释）。
        app_id=_text(ids.get("app_id")),
        user_id=_text(ids.get("user_id")),
        union_id=_text(ids.get("union_id")),
    )


def _history_sender(sender: dict[str, object]) -> LarkSender:
    ident = _text(sender.get("id"))
    id_type = sender.get("id_type")
    sender_type = sender.get("sender_type")
    return LarkSender(
        sender_type=sender_type if isinstance(sender_type, str) else None,
        open_id=ident if id_type == lc.ID_TYPE_OPEN else None,
        app_id=ident if id_type == lc.ID_TYPE_APP else None,
    )


def parse(payload: dict[str, object]) -> tuple[str, LarkMessage]:
    """识别形状并摊平；缺必需字段时抛 :class:`ProviderPayloadError`。"""
    event = payload.get("event")
    event = event if isinstance(event, dict) else payload
    message = event.get("message")
    sender = event.get("sender")
    if isinstance(message, dict) and isinstance(sender, dict):
        return ORIGIN_EVENT, _from_event(message, sender)
    if isinstance(sender, dict) and ("body" in event or "msg_type" in event):
        return ORIGIN_HISTORY, _from_history(event, sender)
    raise ProviderPayloadError(lc.PAYLOAD_INVALID)


def _from_event(message: dict[str, object], sender: dict[str, object]) -> LarkMessage:
    message_id = _text(message.get("message_id"))
    chat_id = _text(message.get("chat_id"))
    if message_id is None or chat_id is None:
        raise ProviderPayloadError(lc.PAYLOAD_INVALID)
    chat_type = message.get("chat_type")
    return LarkMessage(
        message_id=message_id,
        chat_id=chat_id,
        chat_type=chat_type if isinstance(chat_type, str) else None,
        message_type=message.get("message_type"),
        content=message.get("content"),
        sender=_event_sender(sender),
        mentioned_open_ids=_mention_open_ids(message.get("mentions")),
        root_id=_text(message.get("root_id")),
        parent_id=_text(message.get("parent_id")),
        thread_id=_text(message.get("thread_id")),
        create_time_ms=parse_ms(message.get("create_time")),
        raw_sender=sender,
        raw_mentions=message.get("mentions"),
    )


def _from_history(item: dict[str, object], sender: dict[str, object]) -> LarkMessage:
    message_id = _text(item.get("message_id"))
    chat_id = _text(item.get("chat_id"))
    if message_id is None or chat_id is None:
        raise ProviderPayloadError(lc.PAYLOAD_INVALID)
    body = item.get("body")
    return LarkMessage(
        message_id=message_id,
        chat_id=chat_id,
        # 列表接口不带会话类型；由补拉请求的 peer_type 决定（见 lark_history）。
        chat_type=None,
        message_type=item.get("msg_type"),
        content=body.get("content") if isinstance(body, dict) else None,
        sender=_history_sender(sender),
        mentioned_open_ids=_mention_open_ids(item.get("mentions")),
        root_id=_text(item.get("root_id")),
        parent_id=_text(item.get("parent_id")),
        thread_id=_text(item.get("thread_id")),
        create_time_ms=parse_ms(item.get("create_time")),
        deleted=item.get("deleted") is True,
        raw_sender=sender,
        raw_mentions=item.get("mentions"),
    )


def _actor(sender: LarkSender, *, app_id: str, bot_open_id: str | None) -> tuple[str, bool]:
    """``(actor, is_bot)``；本机器人自己的消息抛 ``SELF_MESSAGE``。

    机器人一律以 **app_id** 作 actor（与旧准入链路的机器人名单一致），两条路径同口径。
    ``sender_type`` 缺失时按人处理：兼容不带该字段的旧事件形状。
    """
    if bot_open_id is not None and sender.open_id == bot_open_id:
        raise ProviderPayloadError(lc.SELF_MESSAGE)
    if sender.sender_type not in (None, lc.SENDER_TYPE_USER):
        if sender.app_id is None:
            # 认不出是哪个应用，就无法排除是本机器人自己：宁可丢，也不冒死循环的险。
            raise ProviderPayloadError(lc.BOT_SENDER_UNMAPPED)
        if sender.app_id == app_id:
            raise ProviderPayloadError(lc.SELF_MESSAGE)
        return sender.app_id, True
    subject = sender.open_id or sender.user_id or sender.union_id
    if subject is None:
        raise ProviderPayloadError(lc.PAYLOAD_INVALID)
    return subject, False


def to_event(
    parsed: LarkMessage,
    *,
    origin: str,
    account_id: str,
    app_id: str,
    bot_open_id: str | None,
    peer_type: str | None,
    received_at: int,
) -> ChannelInboundEvent:
    """规范字段 → channel-v1 入站事件。``peer_type`` 给定时覆盖消息自带的会话类型。"""
    log_inbound_shape(origin, parsed.raw_sender, parsed.raw_mentions)
    if parsed.deleted:
        raise ProviderPayloadError(lc.PAYLOAD_INVALID)
    actor, is_bot = _actor(parsed.sender, app_id=app_id, bot_open_id=bot_open_id)
    body = message_body(
        {"message_id": parsed.message_id, "message_type": parsed.message_type, "content": parsed.content}
    )
    if peer_type is None:
        peer_type = lc.PEER_TYPE_DM if parsed.chat_type == lc.CHAT_TYPE_DM else lc.PEER_TYPE_GROUP
    wire.set_message_id(body, parsed.message_id)
    if peer_type != lc.PEER_TYPE_DM and bot_open_id is not None:
        # 群消息一律带 bool；取不到机器人 open_id 时不带，宿主按失败关闭处理（不跑对话）。
        wire.set_message_mentioned(body, bot_open_id in parsed.mentioned_open_ids)
    if parsed.create_time_ms is not None:
        wire.set_message_create_time_ms(body, parsed.create_time_ms)
    if parsed.root_id is not None:
        wire.set_message_root_id(body, parsed.root_id)
    if parsed.parent_id is not None:
        wire.set_message_parent_id(body, parsed.parent_id)
    if parsed.thread_id is not None:
        wire.set_message_thread_id(body, parsed.thread_id)
    sender: dict[str, object] = {"id": actor}
    if is_bot:
        wire.set_sender_is_bot(sender, True)
    reply_target: dict[str, object] = {}
    wire.set_reply_target_message_id(reply_target, parsed.message_id)
    return {
        "schema_version": 1,
        "event_id": f"lark:{parsed.message_id}",
        "provider": ChannelProvider.LARK,
        "account_id": account_id,
        # 不带 peer.thread：宿主按它改对话身份（gateway.rs identity_subject），引用回复会把
        # 一条私聊拆成多条对话。回复链信息放在 message.root_id / parent_id / thread_id。
        "peer": {"type": peer_type, "id": parsed.chat_id},
        "sender": sender,
        "message": body,
        "reply_target": reply_target,
        "received_at": received_at,
    }


def event_payload(data: object) -> dict[str, object] | None:
    """Convert the SDK's typed event into the plain dict :func:`parse` reads.

    Field-by-field instead of a generic marshal: the typed model changes between SDK
    versions, and an attribute that quietly moved should drop one message rather than
    produce an event whose ids are ``None``.
    """
    event = getattr(data, "event", None)
    message = getattr(event, "message", None)
    sender = getattr(event, "sender", None)
    sender_id = getattr(sender, "sender_id", None)
    if message is None or sender_id is None:
        return None
    return {
        "message": {
            "message_id": getattr(message, "message_id", None),
            "root_id": getattr(message, "root_id", None),
            "parent_id": getattr(message, "parent_id", None),
            "thread_id": getattr(message, "thread_id", None),
            "create_time": getattr(message, "create_time", None),
            "chat_id": getattr(message, "chat_id", None),
            "chat_type": getattr(message, "chat_type", None),
            "message_type": getattr(message, "message_type", None),
            "content": getattr(message, "content", None),
            "mentions": _sdk_mentions(getattr(message, "mentions", None)),
        },
        "sender": {
            # sender_type 决定这条是不是机器人发的，normalize 靠它挡住自问自答。
            "sender_type": getattr(sender, "sender_type", None),
            "sender_id": {
                "open_id": getattr(sender_id, "open_id", None),
                "user_id": getattr(sender_id, "user_id", None),
                "union_id": getattr(sender_id, "union_id", None),
                # SDK 的 UserId 模型没有这个属性，这里通常是 None；lark_ws 用原始 JSON 覆盖 sender。
                "app_id": getattr(sender_id, "app_id", None),
            },
        },
    }


def _sdk_mentions(mentions: object) -> list[dict[str, object]]:
    if not isinstance(mentions, list):
        return []
    converted: list[dict[str, object]] = []
    for mention in mentions:
        ident = getattr(mention, "id", None)
        converted.append(
            {
                "key": getattr(mention, "key", None),
                "id": {
                    "open_id": getattr(ident, "open_id", None),
                    "user_id": getattr(ident, "user_id", None),
                    "union_id": getattr(ident, "union_id", None),
                }
                if ident is not None and not isinstance(ident, str)
                else ident,
            }
        )
    return converted
