import json
import time

from connector_app.generated_ack import ChannelDeliveryStatus, ChannelOutboundAck
from connector_app.generated_inbound import ChannelInboundEvent, ChannelProvider
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers.base import (
    CAPABILITY_FILE,
    CAPABILITY_IMAGE,
    CAPABILITY_TEXT,
    OutboundAttachment,
    ProviderAdapter,
    ProviderPayloadError,
)
from connector_app.transport import ConnectorTransport, TransportResponse

MAX_PROVIDER_PAYLOAD_BYTES = 256 * 1024

#: multipart 里装投递本身的字段：内容与发文字时的 JSON 请求体一致，对面只需要多解析一个文件字段。
PAYLOAD_FIELD = "payload"
FILE_FIELD = "file"


class WebhookAdapter(ProviderAdapter):
    capabilities = frozenset({CAPABILITY_TEXT, CAPABILITY_IMAGE, CAPABILITY_FILE})

    def __init__(self, transport: ConnectorTransport, endpoint: str) -> None:
        self._transport = transport
        self._endpoint = endpoint

    def normalize(self, payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
        if len(json.dumps(payload, ensure_ascii=False).encode()) > MAX_PROVIDER_PAYLOAD_BYTES:
            raise ProviderPayloadError("CHANNEL_EVENT_TOO_LARGE")
        event_id = _required_string(payload, "event_id")
        peer_id = _required_string(payload, "peer_id")
        sender_id = _required_string(payload, "sender_id")
        text = _required_string(payload, "text")
        return {
            "schema_version": 1,
            "event_id": event_id,
            "provider": ChannelProvider.WEBHOOK,
            "account_id": account_id,
            "peer": {"type": "dm", "id": peer_id},
            "sender": {"id": sender_id},
            "message": {"type": "text", "text": text},
            "reply_target": {},
            "received_at": int(time.time() * 1000),
        }

    async def send(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        response = await self._transport.request(
            method="POST",
            endpoint=self._endpoint,
            headers={"content-type": "application/json"},
            body=dict(request),
        )
        return _ack(request, response)

    async def send_attachment(
        self,
        request: ChannelOutboundRequest,
        attachment: OutboundAttachment,
    ) -> ChannelOutboundAck:
        """POST multipart/form-data to the same endpoint: the delivery as JSON plus the bytes.

        One request, not upload-then-reference: the far side is the user's own service, and a
        second round trip would only add a state it has to keep between the two calls.
        """
        response = await self._transport.upload(
            endpoint=self._endpoint,
            headers={},
            fields={PAYLOAD_FIELD: json.dumps(dict(request), ensure_ascii=False)},
            file_field=FILE_FIELD,
            file_name=attachment.name or "attachment.bin",
            file_bytes=attachment.data,
            file_mime=attachment.mime_type or "application/octet-stream",
        )
        return _ack(request, response)


def _ack(request: ChannelOutboundRequest, response: TransportResponse) -> ChannelOutboundAck:
    delivered = 200 <= response.status < 300
    provider_id = response.body.get("message_id")
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": ChannelDeliveryStatus.DELIVERED if delivered else ChannelDeliveryStatus.FAILED,
        "provider_message_id": str(provider_id) if provider_id is not None else None,
        "retryable": response.status == 429 or response.status >= 500,
        "error_code": None if delivered else "CHANNEL_PROVIDER_HTTP_ERROR",
        "completed_at": int(time.time() * 1000),
    }


def _required_string(payload: dict[str, object], key: str) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
    return value
