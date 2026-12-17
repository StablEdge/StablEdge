"""T-0452: a failure that belongs to one account is reported *with* that account.

The Host books ``status`` frames carrying ``provider`` / ``account_id`` per account; frames
without them only move the connector-wide status, and the account's card kept saying
"healthy" while its WeChat token had long been revoked. These cases pin which failures name
their account and which stay unscoped on purpose.
"""

import asyncio
import io
import json
from typing import Any

from connector_app import inbound
from connector_app import main as connector_main
from connector_app.main import Connector
from connector_app.providers import registry, wechat_api
from connector_app.transport import InMemoryTransport, TransportResponse

WECHAT = "wechat"
BOT_ID = "bot-1"
WECHAT_SECRET = json.dumps({"bot_token": "secret-token", "base_url": "https://idc.ilink.invalid"})
OK = TransportResponse(200, {"ret": 0, "errcode": 0})
STALE = TransportResponse(200, {"ret": wechat_api.STALE_TOKEN_ERRCODE})
EMPTY_ROUND = TransportResponse(200, {"ret": 0, "get_updates_buf": "cursor-2", "msgs": []})
STATE_DEGRADED = "degraded"
STATE_HEALTHY = "healthy"
PROTOCOL_VERSION = "1.0"
SETTLE_ROUNDS = 20
#: Spelled out (not ``inbound.ERROR_WECHAT_TOKEN_STALE``) so the regression case also runs,
#: and fails on its assertion, against the pre-T-0452 code.
WECHAT_TOKEN_STALE = "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE"

Scoped = tuple[str, str, str, str | None]


def status_frames(stream: io.StringIO) -> list[dict[str, Any]]:
    lines = [json.loads(line) for line in stream.getvalue().splitlines() if line]
    return [frame["payload"] for frame in lines if frame["kind"] == "status"]


def test_a_stale_wechat_token_degrades_its_own_account_end_to_end(monkeypatch) -> None:
    """Regression: before T-0452 this frame carried neither ``provider`` nor ``account_id``."""
    stream = io.StringIO()
    monkeypatch.setattr(connector_main.sys, "stdout", stream)

    async def stop_after_first_pause(self: Connector, _seconds: float) -> None:
        self._stopping.set()  # noqa: SLF001

    monkeypatch.setattr(Connector, "_sleep", stop_after_first_pause)

    async def scenario() -> None:
        connector = Connector(InMemoryTransport([OK, STALE, OK]))
        connector.start({"accounts": [{"provider": WECHAT, "account_id": BOT_ID, "secret": WECHAT_SECRET}]})
        for _ in range(SETTLE_ROUNDS):
            await asyncio.sleep(0)
        await connector.stop()

    asyncio.run(scenario())
    assert status_frames(stream) == [
        {
            "state": STATE_DEGRADED,
            "protocol_version": PROTOCOL_VERSION,
            "provider": WECHAT,
            "account_id": BOT_ID,
            "error_code": WECHAT_TOKEN_STALE,
        }
    ]
    assert inbound.ERROR_WECHAT_TOKEN_STALE == WECHAT_TOKEN_STALE


def scoped_context(provider: str, account_id: str, secret: str, sleep: inbound.Sleep, stopping: asyncio.Event):
    scoped: list[Scoped] = []
    unscoped_degrades: list[str] = []
    unscoped_statuses: list[str] = []
    ctx = registry.make_context(
        provider,
        account_id,
        secret,
        InMemoryTransport([OK, STALE, EMPTY_ROUND, OK]),
        cursor="",
        proxy_url=None,
        forward=lambda _payload: None,
        degrade=unscoped_degrades.append,
        sleep=sleep,
        stopping=stopping,
        emit_frame=lambda _kind, _payload: None,
        emit_status=unscoped_statuses.append,
        emit_account_status=lambda p, a, state, code=None: scoped.append((p, a, state, code)),
    )
    return ctx, scoped, unscoped_degrades, unscoped_statuses


def test_wechat_recovery_after_a_stale_token_clears_the_same_account() -> None:
    async def scenario() -> tuple[list[Scoped], list[str], list[str]]:
        stopping = asyncio.Event()
        pauses: list[float] = []

        async def sleep(seconds: float) -> None:
            pauses.append(seconds)

        ctx, scoped, degrades, statuses = scoped_context(WECHAT, BOT_ID, WECHAT_SECRET, sleep, stopping)

        def report_cursor(_cursor: str) -> None:
            stopping.set()

        registration = registry.register(WECHAT, ctx)
        assert registration is not None and registration.listener is not None
        registration.listener.close()
        # Re-run the loop with a cursor hook that stops after the first good round.
        await inbound.poll_wechat(
            registration.adapter,  # type: ignore[arg-type]
            forward=ctx.forward,
            degrade=ctx.degrade,
            recover=ctx.recover,
            sleep=sleep,
            stopping=stopping,
            report_cursor=report_cursor,
        )
        return scoped, degrades, statuses

    scoped, degrades, statuses = asyncio.run(scenario())
    assert scoped == [
        (WECHAT, BOT_ID, STATE_DEGRADED, inbound.ERROR_WECHAT_TOKEN_STALE),
        (WECHAT, BOT_ID, STATE_HEALTHY, None),
    ]
    # Nothing about this account leaked onto the connector-wide status.
    assert degrades == []
    assert statuses == []


def test_process_level_failures_stay_unscoped(monkeypatch) -> None:
    """A failure no single account owns keeps the old frame shape (no provider/account_id)."""
    stream = io.StringIO()
    monkeypatch.setattr(connector_main.sys, "stdout", stream)
    Connector()._degrade("CHANNEL_CONNECTOR_SOMETHING")  # noqa: SLF001
    assert status_frames(stream) == [
        {"state": STATE_DEGRADED, "protocol_version": PROTOCOL_VERSION, "error_code": "CHANNEL_CONNECTOR_SOMETHING"}
    ]


def test_lark_bot_identity_stays_unscoped_while_inbound_is_scoped() -> None:
    """Identity is not inbound: scoping it would let its healthy wipe the inbound code."""

    async def sleep(_seconds: float) -> None:
        return None

    ctx, scoped, degrades, statuses = scoped_context("lark", "app-a", "secret", sleep, asyncio.Event())
    ctx.process_degrade("CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED")
    ctx.process_recover()
    assert scoped == []
    assert degrades == ["CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED"]
    assert statuses == [STATE_HEALTHY]
    ctx.degrade("CHANNEL_PROVIDER_LARK_CONNECT_FAILED")
    assert scoped == [("lark", "app-a", STATE_DEGRADED, "CHANNEL_PROVIDER_LARK_CONNECT_FAILED")]


def test_qq_reports_recovery_once_its_session_is_ready_again() -> None:
    """Scoped degrades need a matching scoped healthy, or the account's card stays red forever."""
    from connector_app import qq_gateway
    from connector_app.test_qq_gateway import GATEWAY_OK, HELLO, FakeSocket, api, dispatch

    events: list[str] = []
    stopping = asyncio.Event()
    pauses: list[float] = []

    async def sleep(seconds: float) -> None:
        pauses.append(seconds)
        if len(pauses) >= 2:
            stopping.set()

    sockets = [FakeSocket([]), FakeSocket([HELLO, dispatch("READY", {"session_id": "S"}, 1)])]

    async def connect(_url: str) -> FakeSocket:
        return sockets.pop(0)

    asyncio.run(
        qq_gateway.stream_qq(
            api(GATEWAY_OK, GATEWAY_OK),
            forward=lambda _payload: None,
            degrade=lambda code: events.append(code),
            recover=lambda: events.append(STATE_HEALTHY),
            sleep=sleep,
            stopping=stopping,
            connect=connect,
        )
    )
    # The first socket dies before Hello; the second reaches READY, which ends the spell.
    assert events[:2] == [qq_gateway.ERROR_TRANSPORT, STATE_HEALTHY]


def test_a_superseded_wecom_bot_is_reported_on_its_own_account() -> None:
    """Kicked off by another login: no reconnect, and the card must say so (not "healthy")."""
    from connector_app.providers import wecom_runtime
    from connector_app.providers.wecom_constants import ERR_SUPERSEDED
    from connector_app.test_wecom_stream import ScriptedSocket

    kicked = {
        "cmd": "aibot_event_callback",
        "headers": {"req_id": "e1"},
        "body": {"event": {"eventtype": "disconnected_event"}},
    }

    async def scenario() -> tuple[list[Scoped], list[str], list[str]]:
        async def sleep(_seconds: float) -> None:
            return None

        ctx, scoped, degrades, statuses = scoped_context("wecom", "wecom-bot", "s3cret", sleep, asyncio.Event())
        sockets = [ScriptedSocket(frames=[kicked])]

        async def connect(_url: str) -> ScriptedSocket:
            return sockets.pop(0)

        await asyncio.wait_for(
            wecom_runtime.stream_wecom(
                wecom_runtime.WecomSession(ack_timeout=0.05),
                bot_id=ctx.account_id,
                secret=ctx.secret,
                forward=ctx.forward,
                degrade=ctx.degrade,
                recover=ctx.recover,
                sleep=ctx.sleep,
                stopping=ctx.stopping,
                connect=connect,  # type: ignore[arg-type]
            ),
            timeout=2.0,
        )
        return scoped, degrades, statuses

    scoped, degrades, statuses = asyncio.run(scenario())
    assert scoped == [("wecom", "wecom-bot", STATE_DEGRADED, ERR_SUPERSEDED)]
    assert degrades == [] and statuses == []


def test_every_listening_provider_reports_through_the_scoped_degrade() -> None:
    """Telegram / DingTalk / QQ / Discord / WeCom / Slack / WeChat credential: all name the account."""

    async def sleep(_seconds: float) -> None:
        return None

    for provider in ("telegram", "dingtalk", "qq", "discord", "wecom", "slack", WECHAT):
        ctx, scoped, degrades, _ = scoped_context(provider, "acct", "not-json", sleep, asyncio.Event())
        ctx.degrade("CHANNEL_PROVIDER_AUTH_FAILED")
        assert scoped == [(provider, "acct", STATE_DEGRADED, "CHANNEL_PROVIDER_AUTH_FAILED")], provider
        assert degrades == [], provider
    # An unreadable WeChat credential is reported on that account, not on the process.
    ctx, scoped, degrades, _ = scoped_context(WECHAT, BOT_ID, "not-json", sleep, asyncio.Event())
    assert registry.register(WECHAT, ctx) is None
    assert scoped == [(WECHAT, BOT_ID, STATE_DEGRADED, registry.WECHAT_CREDENTIAL_INVALID)]
    assert degrades == []
