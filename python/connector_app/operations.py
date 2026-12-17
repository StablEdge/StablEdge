"""Outbound operations other than "send a new message": typing signals and edits."""

import time

from connector_app.generated_ack import ChannelDeliveryStatus, ChannelOutboundAck
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers.base import ProviderAdapter, ProviderPayloadError


async def signal_typing(adapter: ProviderAdapter, request: ChannelOutboundRequest) -> ChannelOutboundAck:
    """Typing always acks as delivered, even when the provider ignores it.

    It carries no content, so "failed" here would only teach the Host to retry something
    the other side will never see, and would show up in the log next to real delivery
    failures.
    """
    peer = request.get("peer")
    peer_id = peer.get("id") if isinstance(peer, dict) else None
    message = request.get("message")
    message = message if isinstance(message, dict) else {}
    reply_target = request.get("reply_target")
    if isinstance(peer_id, str) and peer_id:
        await adapter.set_typing(
            peer_id,
            active=bool(message.get("active")),
            reply_target=reply_target if isinstance(reply_target, dict) else None,
            failed=bool(message.get("failed")),
        )
    return _ack(request, ChannelDeliveryStatus.DELIVERED, None)


async def edit(adapter: ProviderAdapter, request: ChannelOutboundRequest) -> ChannelOutboundAck:
    """Edit an earlier reply. A provider-side refusal is a normal failed ack, not a crash."""
    try:
        return await adapter.edit(request)
    except ProviderPayloadError as error:
        return _ack(request, ChannelDeliveryStatus.FAILED, str(error))


def _ack(request: ChannelOutboundRequest, status: ChannelDeliveryStatus, error: str | None) -> ChannelOutboundAck:
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": status,
        "provider_message_id": None,
        "retryable": False,
        "error_code": error,
        "completed_at": int(time.time() * 1000),
    }
