"""微信 ClawBot 适配器：iLink 长轮询收，``context_token`` 路由发。

三件与其它渠道不同的事：

* **回复必须带 ``context_token``。** 它是入站消息给的会话句柄，服务端靠它把回复放回同一段
  对话。缺了它服务端不会报错，但消息会飘到别处——一种只有对面才看得见的故障，所以入站一
  路把它带到 ``reply_target`` 里。
* **游标归宿主。** ``get_updates_buf`` 是个不透明串，必须跨进程活下来；这里只上报，落盘在
  宿主（见 ``src-tauri/src/channel/provider_state.rs``）。
* **一条消息只放一个 item。** 文字与媒体永远是两次请求，这与飞书 ``msg_type`` 互斥是同一个
  约束，宿主本来就按两次投递处理。
"""

import json
import sys
import time
import uuid

from connector_app.generated_ack import ChannelDeliveryStatus, ChannelOutboundAck
from connector_app.generated_inbound import ChannelInboundEvent, ChannelProvider
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers import wechat_api, wechat_media
from connector_app.providers.base import (
    CAPABILITY_FILE,
    CAPABILITY_IMAGE,
    CAPABILITY_TEXT,
    AttachmentRef,
    OutboundAttachment,
    ProviderAdapter,
    ProviderPayloadError,
)
from connector_app.transport import ConnectorTransport

MAX_PROVIDER_PAYLOAD_BYTES = 256 * 1024
#: 单条回复的字符上限。服务端的硬上限没有公开，取官方客户端的分片阈值。
MAX_TEXT_CHARS = 4000
#: 出站 client_id 的前缀，服务端只当它是幂等标识。
CLIENT_ID_PREFIX = "stabledge-wechat"


class WechatAdapter(ProviderAdapter):
    capabilities = frozenset({CAPABILITY_TEXT, CAPABILITY_IMAGE, CAPABILITY_FILE})

    def __init__(
        self,
        transport: ConnectorTransport,
        *,
        bot_id: str,
        bot_token: str,
        base_url: str,
        cursor: str = "",
    ) -> None:
        self._transport = transport
        self._bot_id = bot_id
        # 凭据私有：不进帧、不进异常、不进 repr。
        self._token = bot_token
        self._base_url = base_url or wechat_api.FIXED_BASE_URL
        self._cursor = cursor
        self._longpoll_ms = wechat_api.DEFAULT_LONGPOLL_MS
        #: 每个会话最近一次的 typing ticket；没有它就发不了输入态。
        self._typing_tickets: dict[str, str] = {}

    @property
    def cursor(self) -> str:
        return self._cursor

    # ---- 入站 -------------------------------------------------------------

    async def fetch_updates(self) -> list[dict[str, object]]:
        """长轮询一轮，返回这一批消息并就地推进游标。

        客户端超时不是错误：服务端 hold 住请求到期就是"这段时间没人说话"。上层照常再来一
        轮，游标不动。
        """
        response = await self._transport.request(
            method="POST",
            endpoint=wechat_api.endpoint(self._base_url, wechat_api.ENDPOINT_GET_UPDATES),
            headers=wechat_api.post_headers(self._token),
            body={"get_updates_buf": self._cursor, "base_info": wechat_api.base_info()},
            timeout_seconds=self._longpoll_ms / 1000 + wechat_api.LONGPOLL_SLACK_SECONDS,
        )
        body = wechat_api.unwrap(response, "CHANNEL_PROVIDER_WECHAT_ERROR")
        # 服务端会告诉我们它想 hold 多久；跟着走，否则要么白等要么每轮都超时。
        negotiated = body.get("longpolling_timeout_ms")
        if isinstance(negotiated, int) and negotiated > 0:
            self._longpoll_ms = negotiated
        cursor = body.get("get_updates_buf")
        if isinstance(cursor, str) and cursor:
            # 空串表示"没有新进度"，覆盖它等于把进度清零重放。
            self._cursor = cursor
        messages = body.get("msgs")
        return [item for item in messages if isinstance(item, dict)] if isinstance(messages, list) else []

    def normalize(self, payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
        if len(json.dumps(payload, ensure_ascii=False).encode()) > MAX_PROVIDER_PAYLOAD_BYTES:
            raise ProviderPayloadError("CHANNEL_EVENT_TOO_LARGE")
        message_id = payload.get("message_id")
        sender = payload.get("from_user_id")
        if not isinstance(message_id, int | str) or not isinstance(sender, str) or not sender:
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        if payload.get("message_type") == wechat_api.MESSAGE_TYPE_BOT:
            # 机器人自己发的会被回推。不挡住就是自问自答的死循环。
            raise ProviderPayloadError("CHANNEL_PROVIDER_SELF_MESSAGE")
        if payload.get("delete_time_ms"):
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        items = payload.get("item_list")
        items = [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []
        return {
            "schema_version": 1,
            "event_id": f"wechat:{message_id}",
            "provider": ChannelProvider.WECHAT,
            "account_id": account_id,
            # ClawBot 目前只走单聊；`group_id` 字段存在但官方客户端不声明群能力。
            "peer": {"type": "dm", "id": sender},
            "sender": {"id": sender},
            "message": _message_body(str(message_id), items),
            # 回复的落点全在这里：没有它服务端不知道该把话放回哪段对话。
            "reply_target": {
                "context_token": _text(payload.get("context_token")),
                "user_id": sender,
            },
            "received_at": int(time.time() * 1000),
        }

    def pending_attachments(self, event: ChannelInboundEvent) -> list[AttachmentRef]:
        message = event["message"]
        refs = message.get("refs") if isinstance(message, dict) else None
        return list(refs) if isinstance(refs, list) else []

    async def fetch_attachment(self, ref: AttachmentRef) -> bytes:
        response = await self._transport.download(
            endpoint=wechat_media.download_endpoint(ref.handle),
            headers={},
        )
        return wechat_media.decode_download(response, ref.handle)

    def describe_attachment(self, ref: AttachmentRef, data: bytes) -> tuple[str, str]:
        """图片按内容认后缀；文件用服务端给的名字。

        微信的 ``image_item`` 里没有任何文件名字段，所以只能从字节的魔数反推。见
        ``wechat_media.image_shape``。
        """
        if ref.handle.get("kind") == "image":
            return wechat_media.image_shape(data)
        return ref.name or "attachment.bin", ref.mime_type

    # ---- 出站 -------------------------------------------------------------

    async def send(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        text = request["message"].get("text")
        text = text if isinstance(text, str) else ""
        chunks = _split_text(text)
        for chunk in chunks:
            ack = await self._post_item(request, {"type": wechat_api.ITEM_TEXT, "text_item": {"text": chunk}})
            if ack["status"] != ChannelDeliveryStatus.DELIVERED:
                # 一段失败就整条算失败：半条回复比没有回复更难排查。
                return ack
        return _delivered(request)

    async def send_attachment(
        self,
        request: ChannelOutboundRequest,
        attachment: OutboundAttachment,
    ) -> ChannelOutboundAck:
        """加密 → 上传 CDN → 发那个引用。三步任一失败都不该报成已送达。"""
        to_user = _reply_user(request)
        if not to_user:
            return _failed(request, retryable=False, error="CHANNEL_PROVIDER_WECHAT_NO_PEER")
        try:
            item = await self._upload(attachment, to_user)
        except ProviderPayloadError as error:
            _trace(f"attachment upload failed: {error}")
            return _failed(request, retryable=False, error=str(error))
        return await self._post_item(request, item)

    async def _upload(self, attachment: OutboundAttachment, to_user: str) -> dict[str, object]:
        if not attachment.data:
            raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID")
        as_image = (attachment.mime_type or "").startswith("image/")
        media_type = wechat_api.UPLOAD_IMAGE if as_image else wechat_api.UPLOAD_FILE
        aes_key = wechat_media.new_aes_key()
        filekey = wechat_media.new_filekey()
        response = await self._transport.request(
            method="POST",
            endpoint=wechat_api.endpoint(self._base_url, wechat_api.ENDPOINT_GET_UPLOAD_URL),
            headers=wechat_api.post_headers(self._token),
            body={
                **wechat_media.upload_body(
                    filekey=filekey,
                    media_type=media_type,
                    to_user_id=to_user,
                    plaintext=attachment.data,
                    aes_key=aes_key,
                ),
                "base_info": wechat_api.base_info(),
            },
        )
        body = wechat_api.unwrap(response, "CHANNEL_PROVIDER_WECHAT_UPLOAD_FAILED")
        ciphertext = wechat_media.encrypt(attachment.data, aes_key)
        param = await wechat_media.cdn_upload(
            self._transport,
            upload_full_url=_text(body.get("upload_full_url")),
            upload_param=_text(body.get("upload_param")),
            filekey=filekey,
            ciphertext=ciphertext,
        )
        return wechat_media.outbound_item(
            media_type=wechat_api.ITEM_IMAGE if as_image else wechat_api.ITEM_FILE,
            encrypt_query_param=param,
            aes_key=aes_key,
            cipher_size=len(ciphertext),
            raw_size=len(attachment.data),
            name=attachment.name or "attachment.bin",
        )

    async def _post_item(
        self,
        request: ChannelOutboundRequest,
        item: dict[str, object],
    ) -> ChannelOutboundAck:
        to_user = _reply_user(request)
        if not to_user:
            return _failed(request, retryable=False, error="CHANNEL_PROVIDER_WECHAT_NO_PEER")
        try:
            response = await self._transport.request(
                method="POST",
                endpoint=wechat_api.endpoint(self._base_url, wechat_api.ENDPOINT_SEND_MESSAGE),
                headers=wechat_api.post_headers(self._token),
                body={
                    "msg": {
                        # 服务端从 token 推断发件人，这里恒为空串。
                        "from_user_id": "",
                        "to_user_id": to_user,
                        "client_id": f"{CLIENT_ID_PREFIX}:{int(time.time() * 1000)}-{uuid.uuid4().hex[:8]}",
                        "message_type": wechat_api.MESSAGE_TYPE_BOT,
                        "message_state": wechat_api.MESSAGE_STATE_FINISH,
                        "context_token": _context_token(request),
                        "item_list": [item],
                    },
                    "base_info": wechat_api.base_info(),
                },
            )
            wechat_api.unwrap(response, "CHANNEL_PROVIDER_WECHAT_ERROR")
        except wechat_api.StaleTokenError:
            # 重扫码之前重试都是白搭，而且会让服务端更确定这是个坏客户端。
            return _failed(request, retryable=False, error="CHANNEL_PROVIDER_WECHAT_TOKEN_STALE")
        except ProviderPayloadError as error:
            return _failed(request, retryable=False, error=str(error))
        return _delivered(request)

    # ---- 输入态与上下线 ---------------------------------------------------

    async def set_typing(
        self,
        user_id: str,
        *,
        active: bool,
        reply_target: dict[str, object] | None = None,
        failed: bool = False,
    ) -> None:
        """告诉对面"正在输入"。失败一律吞掉：它是锦上添花，不该拖住回复。"""
        _ = (reply_target, failed)
        try:
            ticket = await self._typing_ticket(user_id)
            if not ticket:
                return
            await self._transport.request(
                method="POST",
                endpoint=wechat_api.endpoint(self._base_url, wechat_api.ENDPOINT_SEND_TYPING),
                headers=wechat_api.post_headers(self._token),
                body={
                    "ilink_user_id": user_id,
                    "typing_ticket": ticket,
                    "status": 1 if active else 2,
                    "base_info": wechat_api.base_info(),
                },
            )
        except Exception:
            self._typing_tickets.pop(user_id, None)

    async def _typing_ticket(self, user_id: str) -> str:
        """取（并缓存）这个会话的输入态凭证。

        缓存是必须的：ticket 的有效期以小时计，每次输入都换一次等于把请求量翻倍，而输入态
        本身在真实对话里发得非常频繁。
        """
        known = self._typing_tickets.get(user_id)
        if known:
            return known
        response = await self._transport.request(
            method="POST",
            endpoint=wechat_api.endpoint(self._base_url, wechat_api.ENDPOINT_GET_CONFIG),
            headers=wechat_api.post_headers(self._token),
            body={"ilink_user_id": user_id, "base_info": wechat_api.base_info()},
        )
        ticket = _text(wechat_api.unwrap(response, "CHANNEL_PROVIDER_WECHAT_ERROR").get("typing_ticket"))
        if ticket:
            self._typing_tickets[user_id] = ticket
        return ticket

    async def notify(self, *, online: bool) -> None:
        """上线 / 下线通知。只带 ``base_info``，身份全靠 token。

        失败不阻断：它影响的是对面看到的在线状态，不影响能不能收发。
        """
        path = wechat_api.ENDPOINT_NOTIFY_START if online else wechat_api.ENDPOINT_NOTIFY_STOP
        try:
            await self._transport.request(
                method="POST",
                endpoint=wechat_api.endpoint(self._base_url, path),
                headers=wechat_api.post_headers(self._token),
                body={"base_info": wechat_api.base_info()},
            )
        except Exception as error:
            _trace(f"presence notification failed: {type(error).__name__}")


def _message_body(message_id: str, items: list[dict[str, object]]) -> dict[str, object]:
    """iLink 的 ``item_list`` → 宿主认的四种形状。

    语音特别处理：服务端常常已经附了转写文本，用它就不必下载音频，也不必引入 SILK 解码。
    """
    texts = [
        _text(_item_body(item, "text_item").get("text"))
        for item in items
        if _int(item.get("type")) == wechat_api.ITEM_TEXT
    ]
    for item in items:
        if _int(item.get("type")) == wechat_api.ITEM_VOICE:
            spoken = _text(_item_body(item, "voice_item").get("text"))
            if spoken:
                texts.append(spoken)
    text = "\n".join(part for part in texts if part).strip()
    refs = wechat_media.refs_from_items(message_id, items)
    if not refs:
        if text:
            return {"type": "text", "text": text}
        return {
            "type": "unsupported",
            "text": "[对方发来一条当前无法读取内容的消息]",
        }
    kind = "image" if refs[0].handle.get("kind") == "image" else "file"
    return {
        "type": kind,
        "text": text,
        "attachments": [
            {"attachment_id": ref.attachment_id, "name": ref.name, "mime_type": ref.mime_type} for ref in refs
        ],
        "refs": refs,
    }


def _item_body(item: dict[str, object], field: str) -> dict[str, object]:
    body = item.get(field)
    return body if isinstance(body, dict) else {}


def _split_text(text: str) -> list[str]:
    """按上限切段，优先在换行处断开。空输入仍返回一段，让失败显式发生在 ACK 上。"""
    if len(text) <= MAX_TEXT_CHARS:
        return [text]
    chunks: list[str] = []
    rest = text
    while len(rest) > MAX_TEXT_CHARS:
        window = rest[:MAX_TEXT_CHARS]
        seam = window.rfind("\n")
        cut = seam + 1 if seam > 0 else MAX_TEXT_CHARS
        chunks.append(rest[:cut])
        rest = rest[cut:]
    if rest:
        chunks.append(rest)
    return chunks


def _reply_user(request: ChannelOutboundRequest) -> str:
    """回给谁。``peer.id`` 就是入站的 ``from_user_id``，reply_target 是它的备份。"""
    peer = request.get("peer")
    peer_id = _text(peer.get("id")) if isinstance(peer, dict) else ""
    if peer_id:
        return peer_id
    target = request.get("reply_target")
    return _text(target.get("user_id")) if isinstance(target, dict) else ""


def _context_token(request: ChannelOutboundRequest) -> str:
    target = request.get("reply_target")
    return _text(target.get("context_token")) if isinstance(target, dict) else ""


def _delivered(request: ChannelOutboundRequest) -> ChannelOutboundAck:
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": ChannelDeliveryStatus.DELIVERED,
        # iLink 的 sendmessage 不回消息 id，只回 ret。
        "provider_message_id": None,
        "retryable": False,
        "error_code": None,
        "completed_at": int(time.time() * 1000),
    }


def _failed(request: ChannelOutboundRequest, *, retryable: bool, error: str) -> ChannelOutboundAck:
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": ChannelDeliveryStatus.FAILED,
        "provider_message_id": None,
        "retryable": retryable,
        "error_code": error,
        "completed_at": int(time.time() * 1000),
    }


def _text(value: object) -> str:
    return value if isinstance(value, str) else ""


def _int(value: object) -> int:
    return value if isinstance(value, int) else -1


def _trace(message: str) -> None:
    """诊断行只写 stderr：stdout 是帧流，插一行进去会让宿主丢掉与它相撞的那一帧。"""
    print(f"[wechat] {message}", file=sys.stderr, flush=True)
