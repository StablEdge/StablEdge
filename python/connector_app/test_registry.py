"""The provider registry is the only place that knows provider slugs on the connector side."""

import asyncio

from connector_app.providers import registry
from connector_app.providers.discord import DiscordAdapter
from connector_app.providers.slack import SlackAdapter
from connector_app.providers.webhook import WebhookAdapter
from connector_app.providers.wecom import WecomAdapter
from connector_app.transport import InMemoryTransport


def _context(secret: str, degraded: list[str], stopping: asyncio.Event) -> registry.AccountContext:
    async def sleep(_: float) -> None:
        return None

    return registry.AccountContext(
        account_id="acct",
        secret=secret,
        transport=InMemoryTransport(),
        cursor="",
        proxy_url=None,
        forward=lambda _payload: None,
        degrade=degraded.append,
        sleep=sleep,
        stopping=stopping,
        report_cursor=lambda _cursor: None,
        recover=lambda: None,
    )


def test_every_host_provider_slug_has_a_builder() -> None:
    # Same list as the channel-v1 provider enum; a missing row means "configured, never connects".
    assert set(registry.BUILDERS) == {
        "telegram",
        "dingtalk",
        "lark",
        "wechat",
        "discord",
        "qq",
        "wecom",
        "slack",
        "webhook",
    }


def test_discord_registers_an_adapter_and_a_listener() -> None:
    async def scenario() -> registry.Registration | None:
        stopping = asyncio.Event()
        result = registry.register("discord", _context("token", [], stopping))
        if result is not None and result.listener is not None:
            result.listener.close()
        return result

    result = asyncio.run(scenario())
    assert result is not None
    assert isinstance(result.adapter, DiscordAdapter)
    assert result.listener is not None
    assert result.worker is None


def test_wecom_registers_an_adapter_and_a_listener() -> None:
    async def scenario() -> registry.Registration | None:
        result = registry.register("wecom", _context("s3cret", [], asyncio.Event()))
        if result is not None and result.listener is not None:
            result.listener.close()
        return result

    result = asyncio.run(scenario())
    assert result is not None
    assert isinstance(result.adapter, WecomAdapter)
    assert result.listener is not None
    assert result.worker is None


def test_slack_registers_an_adapter_and_a_listener() -> None:
    secret = '{"app_token": "xapp-1", "bot_token": "xoxb-1"}'
    result = registry.register("slack", _context(secret, [], asyncio.Event()))
    assert result is not None
    assert isinstance(result.adapter, SlackAdapter)
    assert result.listener is not None and result.worker is None
    result.listener.close()


def test_make_context_wires_recovery_and_cursor_reports() -> None:
    frames: list[tuple[str, dict[str, object]]] = []
    statuses: list[str] = []

    async def sleep(_: float) -> None:
        return None

    ctx = registry.make_context(
        "wechat",
        "bot-1",
        "secret",
        InMemoryTransport(),
        cursor="c0",
        proxy_url="http://127.0.0.1:7890",
        forward=lambda _payload: None,
        degrade=lambda _code: None,
        sleep=sleep,
        stopping=asyncio.Event(),
        emit_frame=lambda kind, payload: frames.append((kind, payload)),
        emit_status=statuses.append,
    )
    assert (ctx.account_id, ctx.cursor, ctx.proxy_url) == ("bot-1", "c0", "http://127.0.0.1:7890")
    # recover 只会上报 healthy，不能被拿来报任意状态。
    ctx.recover()
    assert statuses == [registry.STATE_HEALTHY]
    ctx.report_cursor("c1")
    assert frames == [("state", {"schema_version": 1, "provider": "wechat", "account_id": "bot-1", "cursor": "c1"})]


def test_send_only_provider_has_no_listener() -> None:
    result = registry.register("webhook", _context("https://example.invalid/hook", [], asyncio.Event()))
    assert result is not None
    assert isinstance(result.adapter, WebhookAdapter)
    assert result.listener is None and result.worker is None


def test_unknown_provider_and_unreadable_credential_register_nothing() -> None:
    degraded: list[str] = []
    assert registry.register("made-up", _context("s", degraded, asyncio.Event())) is None
    assert registry.register("wechat", _context("not json", degraded, asyncio.Event())) is None
    assert degraded == [registry.WECHAT_CREDENTIAL_INVALID]
