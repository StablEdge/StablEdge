"""Discord adapter: event parsing, 2000-char splitting, rate-limit backoff, uploads, typing."""

import asyncio

import pytest

from connector_app.providers import discord_text
from connector_app.providers.base import OutboundAttachment, ProviderPayloadError
from connector_app.providers.discord import MAX_UPLOAD_BYTES, DiscordAdapter
from connector_app.providers.discord_rest import (
    API_ROOT,
    MAX_RATE_LIMIT_RETRIES,
    MAX_RETRY_AFTER_SECONDS,
    DiscordRest,
    retry_after,
)
from connector_app.transport import InMemoryTransport, TransportResponse

BOT = "999"
TOKEN = "bot-token-secret"


class FakeClock:
    def __init__(self) -> None:
        self.now = 100.0
        self.slept: list[float] = []

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


def make(responses: list[TransportResponse] | None = None) -> tuple[DiscordAdapter, InMemoryTransport, FakeClock]:
    transport = InMemoryTransport(responses)
    clock = FakeClock()
    adapter = DiscordAdapter(DiscordRest(transport, TOKEN, sleep=clock.sleep, clock=clock))
    adapter.bot_user_id = BOT
    return adapter, transport, clock


def message(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "id": "111",
        "channel_id": "222",
        "type": 0,
        "author": {"id": "333", "username": "alice", "global_name": "Alice"},
        "content": "hello",
        "mentions": [],
        "attachments": [],
    }
    return base | overrides


def outbound(text: str = "hi", **message_fields: object) -> dict[str, object]:
    return {
        "schema_version": 1,
        "delivery_id": "d-1",
        "request_id": "r-1",
        "provider": "discord",
        "account_id": "acct",
        "peer": {"type": "dm", "id": "222"},
        "operation": "send",
        "message": {"text": text} | message_fields,
        "attachment_refs": [],
        "reply_target": {},
    }


# --- event parsing -------------------------------------------------------------------------


def test_a_dm_becomes_a_dm_event_on_its_channel() -> None:
    adapter, _, _ = make()
    event = adapter.normalize(message(), account_id="acct")
    assert event["provider"] == "discord"
    assert event["event_id"] == "discord:111"
    assert event["peer"] == {"type": "dm", "id": "222"}
    assert event["sender"] == {"id": "333", "name": "Alice"}
    assert event["message"] == {"type": "text", "text": "hello"}


def test_a_guild_message_needs_a_mention_and_the_mention_is_stripped() -> None:
    adapter, _, _ = make()
    with pytest.raises(ProviderPayloadError, match="NOT_ADDRESSED"):
        adapter.normalize(message(guild_id="g1"), account_id="acct")
    event = adapter.normalize(
        message(guild_id="g1", content=f"<@!{BOT}> what time is it", mentions=[{"id": BOT}]),
        account_id="acct",
    )
    assert event["peer"] == {"type": "group", "id": "222", "guild_id": "g1"}
    assert event["message"]["text"] == "what time is it"


def test_a_reply_to_the_bot_counts_as_addressed() -> None:
    adapter, _, _ = make()
    event = adapter.normalize(
        message(guild_id="g1", referenced_message={"author": {"id": BOT}}),
        account_id="acct",
    )
    assert event["peer"]["type"] == "group"


def test_a_thread_is_its_own_peer() -> None:
    # One Discord thread = one remote conversation: its channel id is the peer.
    adapter, _, _ = make()
    event = adapter.normalize(message(guild_id="g1", channel_id="thread-77", mentions=[{"id": BOT}]), account_id="a")
    assert event["peer"]["id"] == "thread-77"


@pytest.mark.parametrize(
    "author",
    [{"id": BOT, "username": "me"}, {"id": "444", "username": "other-bot", "bot": True}],
)
def test_bot_messages_are_dropped_to_avoid_reply_loops(author: dict[str, object]) -> None:
    adapter, _, _ = make()
    with pytest.raises(ProviderPayloadError, match="SELF_MESSAGE"):
        adapter.normalize(message(author=author), account_id="acct")


def test_system_messages_and_bare_mentions_are_dropped() -> None:
    adapter, _, _ = make()
    with pytest.raises(ProviderPayloadError):
        adapter.normalize(message(type=7), account_id="acct")  # member joined
    with pytest.raises(ProviderPayloadError):
        adapter.normalize(message(content=f"<@{BOT}>", mentions=[{"id": BOT}]), account_id="acct")


def test_attachments_become_refs_without_leaking_the_url_to_the_wire() -> None:
    adapter, _, _ = make()
    item = {"id": "5", "url": "https://cdn.discordapp.com/x.png", "filename": "x.png", "content_type": "image/png"}
    event = adapter.normalize(message(content="look", attachments=[item]), account_id="acct")
    assert event["message"]["type"] == "image"
    assert event["message"]["attachments"] == [
        {"attachment_id": "discord-5", "name": "x.png", "mime_type": "image/png"}
    ]
    (ref,) = adapter.pending_attachments(event)
    assert ref.handle == {"url": "https://cdn.discordapp.com/x.png"}


def test_stickers_become_a_readable_unsupported_note() -> None:
    adapter, _, _ = make()
    event = adapter.normalize(message(content="", sticker_items=[{"id": "1"}]), account_id="acct")
    assert event["message"]["type"] == "unsupported"


# --- splitting -----------------------------------------------------------------------------


def test_split_keeps_every_piece_within_the_limit_and_loses_nothing() -> None:
    text = "\n".join(f"line {index} " + "x" * 50 for index in range(200))
    pieces = discord_text.split_text(text)
    assert len(pieces) > 1
    assert all(len(piece) <= discord_text.MAX_TEXT_CHARS for piece in pieces)
    assert "".join(pieces) == text


def test_split_without_line_breaks_cuts_hard() -> None:
    pieces = discord_text.split_text("a" * 4500)
    assert [len(piece) for piece in pieces] == [2000, 2000, 500]


def test_split_closes_and_reopens_a_code_fence() -> None:
    text = "```\n" + "\n".join("code line " * 5 for _ in range(100)) + "\n```"
    pieces = discord_text.split_text(text)
    assert len(pieces) > 1
    assert all(len(piece) <= discord_text.MAX_TEXT_CHARS for piece in pieces)
    assert all(piece.count("```") % 2 == 0 for piece in pieces)


def test_long_reply_goes_out_as_several_messages_and_acks_every_id() -> None:
    adapter, transport, _ = make([TransportResponse(200, {"id": "m1"}), TransportResponse(200, {"id": "m2"})])
    ack = asyncio.run(adapter.send(outbound("a" * 3000)))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    assert ack["provider_message_id"] == "m1,m2"
    assert [req["endpoint"] for req in transport.requests] == [f"{API_ROOT}/channels/222/messages"] * 2
    assert transport.requests[0]["body"]["allowed_mentions"] == {"parse": []}
    assert transport.requests[0]["headers"]["authorization"] == f"Bot {TOKEN}"


def test_a_failed_piece_fails_the_delivery() -> None:
    adapter, _, _ = make([TransportResponse(200, {"id": "m1"}), TransportResponse(500, {})])
    ack = asyncio.run(adapter.send(outbound("a" * 3000)))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    assert ack["retryable"] is True
    assert ack["provider_message_id"] == "m1"


# --- streaming edits -----------------------------------------------------------------------


def test_edit_patches_existing_pieces_and_appends_new_ones() -> None:
    adapter, transport, _ = make([TransportResponse(200, {"id": "m1"}), TransportResponse(200, {"id": "m2"})])
    request = outbound("a" * 2500, target_message_id="m1") | {"operation": "edit"}
    ack = asyncio.run(adapter.edit(request))  # type: ignore[arg-type]
    assert ack["provider_message_id"] == "m1,m2"
    assert [req["method"] for req in transport.requests] == ["PATCH", "POST"]
    assert str(transport.requests[0]["endpoint"]).endswith("/channels/222/messages/m1")


def test_edit_without_a_target_is_refused() -> None:
    adapter, _, _ = make()
    ack = asyncio.run(adapter.edit(outbound("x") | {"operation": "edit"}))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_EDIT_TARGET_MISSING"


# --- rate limits ---------------------------------------------------------------------------


def test_429_waits_retry_after_then_retries() -> None:
    adapter, transport, clock = make(
        [TransportResponse(429, {"retry_after": 1.5, "global": False}), TransportResponse(200, {"id": "m1"})]
    )
    ack = asyncio.run(adapter.send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    assert clock.slept == [1.5]
    assert len(transport.requests) == 2


def test_persistent_429_gives_up_as_retryable() -> None:
    adapter, transport, _ = make([TransportResponse(429, {"retry_after": 0.1})] * (MAX_RATE_LIMIT_RETRIES + 1))
    ack = asyncio.run(adapter.send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    assert ack["retryable"] is True
    assert len(transport.requests) == MAX_RATE_LIMIT_RETRIES + 1


def test_an_exhausted_bucket_delays_the_next_call_on_that_channel_only() -> None:
    transport = InMemoryTransport(
        [
            TransportResponse(200, {"id": "m1"}, {"x-ratelimit-remaining": "0", "x-ratelimit-reset-after": "2"}),
            TransportResponse(200, {"id": "m2"}),
            TransportResponse(200, {"id": "m3"}),
        ]
    )
    clock = FakeClock()
    rest = DiscordRest(transport, TOKEN, sleep=clock.sleep, clock=clock)

    async def run() -> None:
        await rest.call("POST", "/channels/1/messages", {}, bucket="1")
        await rest.call("POST", "/channels/2/messages", {}, bucket="2")
        assert clock.slept == []
        await rest.call("POST", "/channels/1/messages", {}, bucket="1")

    asyncio.run(run())
    assert clock.slept == [2.0]


def test_a_global_429_blocks_every_bucket() -> None:
    transport = InMemoryTransport(
        [
            TransportResponse(429, {"retry_after": 3, "global": True}),
            TransportResponse(200, {}),
            TransportResponse(200, {}),
        ]
    )
    clock = FakeClock()
    rest = DiscordRest(transport, TOKEN, sleep=clock.sleep, clock=clock)
    asyncio.run(rest.call("POST", "/x", {}, bucket="1"))
    assert clock.slept == [3.0]


def test_retry_after_is_capped_and_defaults_when_missing() -> None:
    assert retry_after(TransportResponse(429, {"retry_after": 999})) == MAX_RETRY_AFTER_SECONDS
    assert retry_after(TransportResponse(429, {}, {"retry-after": "2"})) == 2.0
    assert retry_after(TransportResponse(429, {})) > 0


# --- auth vs other failures ----------------------------------------------------------------


def test_401_on_send_is_reported_as_an_auth_failure() -> None:
    adapter, _, _ = make([TransportResponse(401, {"message": "401: Unauthorized"})])
    ack = asyncio.run(adapter.send(outbound()))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_AUTH_FAILED"
    assert ack["retryable"] is False


# --- attachments ---------------------------------------------------------------------------


def test_upload_is_one_multipart_post_with_payload_json() -> None:
    adapter, transport, _ = make([TransportResponse(200, {"id": "f1"})])
    attachment = OutboundAttachment("a1", "shot.png", "image/png", b"png")
    ack = asyncio.run(adapter.send_attachment(outbound(""), attachment))  # type: ignore[arg-type]
    assert ack["provider_message_id"] == "f1"
    (upload,) = transport.uploads
    assert upload["file_field"] == "files[0]"
    assert "payload_json" in upload["fields"]
    assert "content-type" not in upload["headers"]


def test_oversized_upload_is_refused_without_touching_the_network() -> None:
    adapter, transport, _ = make()
    attachment = OutboundAttachment("a1", "big.bin", "", b"0" * (MAX_UPLOAD_BYTES + 1))
    ack = asyncio.run(adapter.send_attachment(outbound(""), attachment))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_DISCORD_UPLOAD_FAILED"
    assert transport.uploads == []


def test_inbound_download_never_sends_the_bot_token() -> None:
    adapter, transport, _ = make()
    ref = discord_text.attachment_refs(
        {"attachments": [{"id": "1", "url": "https://cdn.discordapp.com/a", "filename": "a"}]}
    )[0]
    with pytest.raises(ProviderPayloadError):
        asyncio.run(adapter.fetch_attachment(ref))  # empty body → failure
    assert "authorization" not in transport.downloads[0]["headers"]


# --- typing --------------------------------------------------------------------------------


def test_typing_renews_until_stopped() -> None:
    adapter, transport, _ = make([TransportResponse(204, {})] * 4)

    async def run() -> None:
        await adapter.set_typing("222", active=True)
        await asyncio.sleep(0)
        await adapter.set_typing("222", active=False)

    asyncio.run(run())
    assert transport.requests[0]["endpoint"] == f"{API_ROOT}/channels/222/typing"
