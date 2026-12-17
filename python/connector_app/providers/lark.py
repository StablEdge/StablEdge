"""Lark / Feishu adapter: SDK long connection inbound, plain HTTP outbound.

Feishu's long connection (the only inbound path that works without a public callback URL)
speaks **protobuf frames** after a proprietary handshake, and the only implementation is the
official ``lark-oapi`` SDK. So inbound depends on the SDK, while outbound deliberately does
not: sending is an ordinary REST call, and keeping it on our own transport is what makes
``send`` unit-testable without a network or the SDK. The SDK thread lives in
:mod:`lark_ws`; inbound parsing in :mod:`lark_inbound`; history backfill in
:mod:`lark_history`.

The SDK keeps its websocket client on a module-global event loop, so one interpreter can
hold only one long connection: each Lark account runs :class:`LarkLongConnection` in its own
child (``lark_worker`` / ``lark_supervisor``). The adapter itself (normalize with
``mentioned``, backfill, send) stays in the connector process, one instance per account.
"""

import json
import time

from connector_app import generated_inbound as inbound_wire
from connector_app import generated_outbound as outbound_wire
from connector_app.generated_ack import ChannelDeliveryStatus, ChannelOutboundAck
from connector_app.generated_backfill_request import ChannelBackfillRequest
from connector_app.generated_backfill_result import ChannelBackfillResult
from connector_app.generated_inbound import ChannelInboundEvent
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers import lark_constants as lc
from connector_app.providers import lark_history, lark_inbound, lark_media, lark_rate
from connector_app.providers.base import (
    CAPABILITY_FILE,
    CAPABILITY_IMAGE,
    CAPABILITY_TEXT,
    AttachmentRef,
    EmitEvent,
    OutboundAttachment,
    ProviderAdapter,
    ProviderPayloadError,
)
from connector_app.providers.lark_diag import trace as _trace
from connector_app.providers.lark_inbound import event_payload as _event_payload
from connector_app.providers.lark_message import post_content
from connector_app.providers.lark_reactions import ProcessingReactions
from connector_app.providers.lark_ws import LarkLongConnection, _drop_heartbeat_records
from connector_app.transport import ConnectorTransport, TransportResponse

__all__ = ["API_ROOT", "LarkAdapter", "LarkLongConnection", "_drop_heartbeat_records", "_event_payload"]

API_ROOT = lc.API_ROOT
MAX_PROVIDER_PAYLOAD_BYTES = 256 * 1024
#: Refresh the tenant token this many seconds before it expires, so a reply never races it.
TOKEN_REFRESH_MARGIN_SECONDS = 120


class LarkAdapter(ProviderAdapter):
    capabilities = frozenset({CAPABILITY_TEXT, CAPABILITY_IMAGE, CAPABILITY_FILE})

    def __init__(self, transport: ConnectorTransport, app_id: str, app_secret: str) -> None:
        self._transport = transport
        # Credentials stay private: never rendered into frames, errors or repr.
        self._app_id = app_id
        self._app_secret = app_secret
        self._token: str | None = None
        self._token_expires_at = 0.0
        self._reactions = ProcessingReactions(self._call, API_ROOT)
        #: 本机器人的 open_id，来自 `/bot/v3/info`。没取到时群消息不带 `mentioned`（见 normalize）。
        self._bot_open_id: str | None = None

    @property
    def bot_open_id(self) -> str | None:
        return self._bot_open_id

    def normalize(self, payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
        """实时事件或列表接口的一条 → 入站事件（两种形状见 :mod:`lark_inbound`）。

        同步、不联网：`mentioned` 用的是已缓存的机器人 open_id。本机器人自己发的消息抛
        ``SELF_MESSAGE``：应用开了 include_bot 类权限时它会被推回来，不拦住就是自问自答的死循环。
        别的机器人（CI 通知）照常上送并带 ``sender.is_bot``，宿主不为它跑对话轮次。
        """
        return self._normalize(payload, account_id=account_id, peer_type=None)

    def _normalize(
        self,
        payload: dict[str, object],
        *,
        account_id: str,
        peer_type: str | None,
    ) -> ChannelInboundEvent:
        if len(json.dumps(payload, ensure_ascii=False).encode()) > MAX_PROVIDER_PAYLOAD_BYTES:
            raise ProviderPayloadError("CHANNEL_EVENT_TOO_LARGE")
        origin, parsed = lark_inbound.parse(payload)
        return lark_inbound.to_event(
            parsed,
            origin=origin,
            account_id=account_id,
            app_id=self._app_id,
            bot_open_id=self._bot_open_id,
            peer_type=peer_type,
            received_at=int(time.time() * 1000),
        )

    async def load_bot_identity(self) -> bool:
        """取并缓存机器人 open_id（判断群消息是否 @ 本机器人、认出自己发的消息都靠它）。

        返回体里机器人信息在顶层 ``bot``（不在 ``data``），两处都认。"""
        response = await self._call("GET", f"{API_ROOT}{lc.PATH_BOT_INFO}", {})
        if response is None or not (200 <= response.status < 300) or response.body.get("code") != 0:
            if response is not None:
                _trace(f"bot info rejected status={response.status} code={response.body.get('code')}")
            return False
        bot = response.body.get("bot")
        if not isinstance(bot, dict):
            data = response.body.get("data")
            bot = data.get("bot") if isinstance(data, dict) else None
        open_id = bot.get("open_id") if isinstance(bot, dict) else None
        if not isinstance(open_id, str) or not open_id:
            return False
        self._bot_open_id = open_id
        return True

    async def backfill(self, request: ChannelBackfillRequest, emit: EmitEvent) -> ChannelBackfillResult:
        """按请求里的 ``since_ms`` 补拉一个会话；每条走同一个 normalize 并标 ``backfill``。"""
        peer_type = request.get("peer_type")

        async def fetch_page(endpoint: str) -> TransportResponse | None:
            return await self._call("GET", endpoint, {})

        def normalize(item: dict[str, object]) -> ChannelInboundEvent:
            event = self._normalize(item, account_id=request["account_id"], peer_type=peer_type)
            inbound_wire.set_message_backfill(event["message"], True)
            return event

        return await lark_history.run(request, fetch_page=fetch_page, normalize=normalize, emit=emit)

    def pending_attachments(self, event: ChannelInboundEvent) -> list[AttachmentRef]:
        message = event["message"]
        refs = message.get("refs") if isinstance(message, dict) else None
        return list(refs) if isinstance(refs, list) else []

    async def fetch_attachment(self, ref: AttachmentRef) -> bytes:
        """Download one resource this message points at.

        Uses the same ``im:message`` permission as receiving; there is no separate download
        scope (a mistake worth naming: ``im:message.resource`` does not exist).
        """
        message_id = ref.handle.get("message_id", "")
        file_key = ref.handle.get("file_key", "")
        kind = ref.handle.get("type", lark_media.RESOURCE_FILE)
        if not message_id or not file_key:
            raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID")
        token = await self._tenant_token()
        response = await self._transport.download(
            endpoint=lark_media.resource_endpoint(API_ROOT, message_id, file_key, kind),
            headers={"authorization": f"Bearer {token}"},
        )
        if not (200 <= response.status < 300) or not response.data:
            if response.status in (401, 403):
                self._token = None
            raise ProviderPayloadError("CHANNEL_PROVIDER_LARK_DOWNLOAD_FAILED")
        return response.data

    async def send_attachment(
        self,
        request: ChannelOutboundRequest,
        attachment: OutboundAttachment,
    ) -> ChannelOutboundAck:
        """Upload the bytes, then send the key as its own message.

        Both legs are timed on stderr. Sending a file is three network calls (token, upload,
        send) and the Host gives the whole thing a deadline; when that deadline is what fails,
        the only way to tell "Feishu is slow" from "our limit is too tight" is to know which
        leg burned the time.
        """
        started = time.monotonic()
        try:
            token = await self._tenant_token()
            as_image = (attachment.mime_type or "").startswith("image/")
            msg_type, content = await lark_media.upload(
                self._transport,
                api_root=API_ROOT,
                token=token,
                attachment=attachment,
                as_image=as_image,
            )
        except ProviderPayloadError as error:
            # Upload failures are usually a missing `im:resource` scope, which retrying
            # cannot fix; surface the code so the Host log names the real cause.
            _trace(f"upload failed after {_ms(started)}ms: {error}")
            return _failed(request, retryable=False, error=str(error))
        uploaded = time.monotonic()
        _trace(f"upload ok in {_ms(started)}ms ({len(attachment.data)} bytes, as_image={as_image})")
        ack = await self._post_message(request, msg_type, content)
        _trace(f"send ok in {_ms(uploaded)}ms, status={ack['status']}")
        return ack

    async def _tenant_token(self) -> str:
        """Fetch (and cache) the tenant access token every send needs.

        Cached because it is valid for ~2h: asking per reply would double the request count
        and make Feishu's own rate limit the thing that breaks replies.
        """
        if self._token is not None and time.monotonic() < self._token_expires_at:
            return self._token
        response = await self._transport.request(
            method="POST",
            endpoint=f"{API_ROOT}/auth/v3/tenant_access_token/internal",
            headers={"content-type": "application/json"},
            body={"app_id": self._app_id, "app_secret": self._app_secret},
        )
        token = response.body.get("tenant_access_token")
        if not (200 <= response.status < 300) or response.body.get("code") != 0 or not isinstance(token, str):
            raise ProviderPayloadError("CHANNEL_PROVIDER_LARK_AUTH_FAILED")
        expire = response.body.get("expire")
        lifetime = expire if isinstance(expire, int) else 0
        self._token = token
        self._token_expires_at = time.monotonic() + max(lifetime - TOKEN_REFRESH_MARGIN_SECONDS, 0)
        return token

    async def send(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        """Send one reply as a rich-text (``post``) message so Markdown renders.

        No chunking: Feishu takes far more than the Host's 64 KiB outbound cap. Reply mode,
        the dedupe key and rate-limit backoff are handled in :meth:`_post_message`."""
        text = request["message"].get("text")
        return await self._post_message(request, "post", post_content(text if isinstance(text, str) else ""))

    async def edit(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        """Replace an earlier reply with longer text: this is how a streamed reply grows.

        Feishu caps a message at 20 edits; the Host budgets for that, so a rejection here
        (``_230072``) is reported as-is and the Host falls back to a fresh message.
        """
        message = request["message"]
        target = message.get("target_message_id")
        text = message.get("text")
        if not isinstance(target, str) or not target:
            return _failed(request, retryable=False, error="CHANNEL_EDIT_TARGET_MISSING")
        response = await self._limited(
            "PUT",
            f"{API_ROOT}/im/v1/messages/{target}",
            {"msg_type": "post", "content": post_content(text if isinstance(text, str) else "")},
        )
        return self._ack(request, response)

    async def set_typing(
        self,
        user_id: str,
        *,
        active: bool,
        reply_target: dict[str, object] | None = None,
        failed: bool = False,
    ) -> None:
        """No typing API on Feishu bots: mark the person's own message instead."""
        message_id = (reply_target or {}).get("message_id")
        if not isinstance(message_id, str) or not message_id:
            return
        if active:
            await self._reactions.start(message_id)
        else:
            await self._reactions.finish(message_id, failed=failed)

    async def _call(self, method: str, endpoint: str, body: dict[str, object]) -> TransportResponse | None:
        """One authenticated JSON call; ``None`` when no tenant token can be had."""
        try:
            token = await self._tenant_token()
        except ProviderPayloadError:
            return None
        return await self._transport.request(
            method=method,
            endpoint=endpoint,
            headers={"content-type": "application/json", "authorization": f"Bearer {token}"},
            body=body,
        )

    async def _limited(self, method: str, endpoint: str, body: dict[str, object]) -> TransportResponse | None:
        """``_call``，被限流（429 或 400 + 230020 / 99991400）时原地退避重试一次。"""
        return await lark_rate.with_backoff(lambda: self._call(method, endpoint, body))

    async def _post_message(
        self,
        request: ChannelOutboundRequest,
        msg_type: str,
        content: str,
    ) -> ChannelOutboundAck:
        """The one call that actually puts a message in the chat, whatever its type.

        ``message.reply_in_thread`` + ``reply_target.message_id`` → 挂在原消息下回复；飞书说这条
        原消息回复不了（``REPLY_FALLBACK_CODES``：撤回、删除、不可见等）时改发到会话，不丢通知。``message.dedupe_key``
        截到 50 字符作飞书的 ``uuid``：它由宿主按触发与副作用算出，重试和别的设备上都一样，
        飞书一小时内据此去重（限流后的原地重试也靠它）。``delivery_id`` 每次重试都会变，故意不用。"""
        message = request["message"]
        key = outbound_wire.message_dedupe_key(message)
        uuid = key[: lc.UUID_MAX_CHARS] if key else None
        target = outbound_wire.reply_target_message_id(request["reply_target"])
        if outbound_wire.message_reply_in_thread(message) is True and target:
            body: dict[str, object] = {"msg_type": msg_type, "content": content}
            if uuid:
                body["uuid"] = uuid
            replied = await self._limited("POST", f"{API_ROOT}{lc.PATH_MESSAGES}/{target}{lc.REPLY_SUFFIX}", body)
            if replied is None or replied.body.get("code") not in lc.REPLY_FALLBACK_CODES:
                return self._ack(request, replied)
            _trace(f"reply refused code={replied.body.get('code')}; sending to the chat instead")
        body = {"receive_id": request["peer"].get("id"), "msg_type": msg_type, "content": content}
        if uuid:
            body["uuid"] = uuid
        response = await self._limited("POST", f"{API_ROOT}{lc.PATH_MESSAGES}{lc.SEND_QUERY}", body)
        return self._ack(request, response)

    def _ack(self, request: ChannelOutboundRequest, response: TransportResponse | None) -> ChannelOutboundAck:
        if response is None:
            # A rejected credential will keep being rejected; retrying only burns quota.
            return _failed(request, retryable=False, error="CHANNEL_PROVIDER_LARK_AUTH_FAILED")
        code = response.body.get("code")
        if not (200 <= response.status < 300) or code != 0:
            if response.status in (401, 403):
                # Token may have been revoked mid-flight; drop it so the next try re-fetches.
                self._token = None
            # Feishu's business code is the only thing that tells "bot not in chat" apart from
            # "missing im:message scope"; without it the Host log is a dead end.
            _trace(f"send rejected status={response.status} code={code} msg={response.body.get('msg')}")
            suffix = f"_{code}" if isinstance(code, int) and code else f"_HTTP_{response.status}"
            return _failed(
                request,
                # 429 / 5xx，以及 HTTP 400 带限流业务码（230020 / 99991400）：都交宿主稍后重试。
                retryable=response.status >= lc.HTTP_SERVER_ERROR or lark_rate.is_rate_limited(response),
                error=f"CHANNEL_PROVIDER_LARK_ERROR{suffix}",
            )
        data = response.body.get("data")
        provider_id = data.get("message_id") if isinstance(data, dict) else None
        return {
            "schema_version": 1,
            "delivery_id": request["delivery_id"],
            "status": ChannelDeliveryStatus.DELIVERED,
            "provider_message_id": provider_id if isinstance(provider_id, str) else None,
            "retryable": False,
            "error_code": None,
            "completed_at": int(time.time() * 1000),
        }


def _ms(since: float) -> int:
    return int((time.monotonic() - since) * 1000)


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
