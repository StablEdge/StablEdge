"""Slack adapter: event normalisation, outbound calls, rate limits and error codes (all mocked)."""

import asyncio

import pytest

from connector_app.generated_inbound import ChannelProvider
from connector_app.providers import slack_api
from connector_app.providers.base import OutboundAttachment, ProviderPayloadError
from connector_app.providers.slack import MAX_TEXT_CHARS, SlackAdapter, split_text
from connector_app.providers.slack_markdown import from_mrkdwn, to_mrkdwn
from connector_app.transport import BinaryResponse, InMemoryTransport, TransportResponse

BOT_USER = "U0BOT"


def adapter(transport: InMemoryTransport | None = None) -> SlackAdapter:
    slack = SlackAdapter(transport or InMemoryTransport(), app_token="xapp-1", bot_token="xoxb-1")
    slack.bot_user_id, slack.bot_id = BOT_USER, "B0BOT"
    return slack


def envelope(**event: object) -> dict[str, object]:
    base: dict[str, object] = {"type": "message", "channel": "C1", "ts": "171.2", "user": "U1", "text": "hi"}
    return {"type": "event_callback", "team_id": "T1", "event": base | event}


def outbound(**extra: object) -> dict[str, object]:
    return {
        "schema_version": 1,
        "delivery_id": "d-1",
        "request_id": "reply:e",
        "provider": "slack",
        "account_id": "A1",
        "peer": {"type": "channel", "id": "C1", "thread": "171.1"},
        "operation": "send",
        "message": {"type": "text", "text": "**好**"},
        "attachment_refs": [],
        "reply_target": {"thread_ts": "171.1"},
    } | extra


def ok(**body: object) -> TransportResponse:
    return TransportResponse(200, {"ok": True} | body)


def test_dm_top_level_is_one_conversation_per_person() -> None:
    event = adapter().normalize(envelope(channel="D1", channel_type="im"), account_id="A1")
    assert event["provider"] == ChannelProvider.SLACK
    assert event["peer"] == {"type": "dm", "id": "D1", "workspace": "T1"}
    assert event["sender"] == {"id": "U1", "is_bot": False}
    assert event["reply_target"] == {}


def test_a_channel_mention_starts_its_own_thread_and_is_flagged() -> None:
    event = adapter().normalize(
        envelope(type="app_mention", text=f"<@{BOT_USER}> 看下 <https://a.com|这里>"), account_id="A1"
    )
    assert event["peer"]["thread"] == "171.2"
    assert event["reply_target"] == {"thread_ts": "171.2"}
    message = event["message"]
    assert message["text"] == "看下 这里"
    assert message["mentioned"] is True
    assert message["id"] == "171.2"
    assert message["permalink"] == "https://slack.com/archives/C1/p1712"


def test_replies_inside_a_thread_stay_in_that_thread() -> None:
    event = adapter().normalize(envelope(thread_ts="170.0", channel_type="channel"), account_id="A1")
    assert event["peer"]["thread"] == "170.0"
    assert event["message"]["mentioned"] is False


def test_the_message_twin_of_an_app_mention_is_dropped() -> None:
    with pytest.raises(ProviderPayloadError):
        adapter().normalize(envelope(text=f"<@{BOT_USER}> hi", channel_type="channel"), account_id="A1")


def test_own_echo_is_dropped_but_other_bots_go_up_flagged() -> None:
    with pytest.raises(ProviderPayloadError) as caught:
        adapter().normalize(envelope(bot_id="B0BOT", subtype="bot_message", user=None), account_id="A1")
    assert str(caught.value) == "CHANNEL_PROVIDER_SELF_MESSAGE"
    event = adapter().normalize(envelope(bot_id="B9", subtype="bot_message", user=None), account_id="A1")
    assert event["sender"] == {"id": "B9", "is_bot": True}


def test_edits_and_joins_are_not_conversation() -> None:
    for subtype in ("message_changed", "channel_join"):
        with pytest.raises(ProviderPayloadError):
            adapter().normalize(envelope(subtype=subtype), account_id="A1")


def test_shared_files_become_refs_downloaded_with_the_bot_token() -> None:
    files = [{"id": "F1", "name": "a.png", "mimetype": "image/png", "url_private_download": "https://files/F1"}]
    transport = InMemoryTransport(downloads=[BinaryResponse(200, b"png", {"content-type": "image/png"})])
    slack = adapter(transport)
    event = slack.normalize(envelope(subtype="file_share", files=files), account_id="A1")
    assert event["message"]["type"] == "image"
    refs = slack.pending_attachments(event)
    assert asyncio.run(slack.fetch_attachment(refs[0])) == b"png"
    assert transport.downloads[0]["headers"] == {"authorization": "Bearer xoxb-1"}


def test_an_html_login_page_is_a_failed_download() -> None:
    files = [{"id": "F1", "name": "a.txt", "url_private_download": "https://files/F1"}]
    transport = InMemoryTransport(downloads=[BinaryResponse(200, b"<html>", {"content-type": "text/html"})])
    slack = adapter(transport)
    ref = slack.pending_attachments(slack.normalize(envelope(files=files), account_id="A1"))[0]
    with pytest.raises(ProviderPayloadError):
        asyncio.run(slack.fetch_attachment(ref))


def test_send_posts_mrkdwn_into_the_thread_and_returns_the_ts() -> None:
    transport = InMemoryTransport([ok(ts="171.9")])
    ack = asyncio.run(adapter(transport).send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "delivered" and ack["provider_message_id"] == "171.9"
    call = transport.requests[0]
    assert str(call["endpoint"]).endswith("/chat.postMessage")
    assert call["body"] == {"channel": "C1", "text": "*好*", "mrkdwn": True, "thread_ts": "171.1"}
    assert call["headers"]["authorization"] == "Bearer xoxb-1"


def test_edit_uses_chat_update_on_the_target() -> None:
    transport = InMemoryTransport([ok()])
    request = outbound(operation="edit", message={"text": "更长", "target_message_id": "171.9"})
    ack = asyncio.run(adapter(transport).edit(request))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    assert transport.requests[0]["body"] == {"channel": "C1", "ts": "171.9", "text": "更长"}


def test_a_short_rate_limit_is_waited_out_once() -> None:
    waits: list[float] = []

    async def sleep(seconds: float) -> None:
        waits.append(seconds)

    limited = TransportResponse(429, {"ok": False, "error": "ratelimited"}, {"retry-after": "2"})
    transport = InMemoryTransport([limited, ok(ts="1")])
    body = asyncio.run(slack_api.call(transport, "xoxb-1", slack_api.METHOD_POST_MESSAGE, {}, sleep=sleep))
    assert body["ts"] == "1" and waits == [2.0]


def test_a_long_rate_limit_fails_retryable() -> None:
    limited = TransportResponse(429, {}, {"retry-after": "120"})
    ack = asyncio.run(adapter(InMemoryTransport([limited])).send(outbound()))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_RATE_LIMITED" and ack["retryable"] is True


@pytest.mark.parametrize(
    ("error", "code"),
    [
        ("invalid_auth", "CHANNEL_PROVIDER_AUTH_FAILED"),
        ("token_revoked", "CHANNEL_PROVIDER_AUTH_FAILED"),
        ("missing_scope", "CHANNEL_PROVIDER_SCOPE_MISSING"),
        ("not_in_channel", "CHANNEL_PROVIDER_NOT_IN_CHANNEL"),
        ("msg_too_long", "CHANNEL_PROVIDER_REJECTED"),
    ],
)
def test_slack_errors_map_onto_generic_codes(error: str, code: str) -> None:
    transport = InMemoryTransport([TransportResponse(200, {"ok": False, "error": error})])
    ack = asyncio.run(adapter(transport).send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "failed" and ack["error_code"] == code


def test_attachment_goes_through_the_external_upload_flow() -> None:
    transport = InMemoryTransport(
        [ok(upload_url="https://upload/x", file_id="F9"), ok()],
        downloads=[BinaryResponse(200, b"OK")],
    )
    attachment = OutboundAttachment("att", "r.pdf", "application/pdf", b"%PDF")
    ack = asyncio.run(adapter(transport).send_attachment(outbound(), attachment))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    assert "filename=r.pdf" in str(transport.requests[0]["endpoint"])
    assert transport.byte_posts[0]["data"] == b"%PDF"
    assert transport.requests[1]["body"] == {
        "files": [{"id": "F9", "title": "r.pdf"}],
        "channel_id": "C1",
        "thread_ts": "171.1",
    }


def test_upload_refusals_use_the_generic_upload_code() -> None:
    transport = InMemoryTransport([TransportResponse(200, {"ok": False, "error": "invalid_arguments"})])
    attachment = OutboundAttachment("att", "r.pdf", "application/pdf", b"%PDF")
    ack = asyncio.run(adapter(transport).send_attachment(outbound(), attachment))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_UPLOAD_FAILED"


def test_long_replies_are_split_at_line_breaks() -> None:
    text = ("x" * 100 + "\n") * (MAX_TEXT_CHARS // 50)
    chunks = split_text(text)
    assert len(chunks) > 1 and all(len(chunk) <= MAX_TEXT_CHARS for chunk in chunks)


def test_credential_is_two_tokens_and_never_repr_ed() -> None:
    assert slack_api.parse_credential('{"app_token": "xapp-a", "bot_token": "xoxb-b"}') == ("xapp-a", "xoxb-b")
    for bad in ("xoxb-b", '{"app_token": "xapp-a"}', "[]"):
        with pytest.raises(ProviderPayloadError):
            slack_api.parse_credential(bad)
    assert "xoxb" not in repr(adapter())


def test_markdown_converts_to_mrkdwn_without_touching_code() -> None:
    converted = to_mrkdwn("# 标题\n**粗** *斜* ~~删~~ a<b\n[文档](https://x.com)\n```py\nx = a**2\n```\n- 项")
    assert converted == "*标题*\n*粗* _斜_ ~删~ a&lt;b\n<https://x.com|文档>\n```x = a**2\n```\n• 项"
    assert to_mrkdwn("未闭合 ``` 围栏") == "未闭合 ``` 围栏"
    assert from_mrkdwn("<@U1> &lt;tag&gt; <#C1|general> <!here>") == "<tag> #general @here"
