"""Provider registry: slug → how to bring one account up.

The control plane (``main.py``) knows nothing about any particular provider. It parses the
start frame, builds an :class:`AccountContext` and asks :func:`register` for a
:class:`Registration` — an adapter plus whatever keeps inbound flowing. Adding a provider is
one builder here and one row in :data:`BUILDERS`; ``main.py`` does not change. The context
itself is assembled by :func:`make_context`, so the per-account wiring (cursor reports,
recovery reports) lives next to the fields it fills.

``account_id`` doubles as the provider-side app identity (Telegram: any label you pick;
Lark: App ID; DingTalk: Client ID/AppKey; WeChat: the bot id the QR scan returned; Discord:
Application ID or any label; QQ: AppID; WeCom: Bot ID; Slack: any label), and ``secret`` is the matching token
(Slack: a JSON blob with the app-level and bot tokens). One secret per account
is what lets every provider share the same keyring slot and the same settings row.
"""

import asyncio
import json
import sys
from collections.abc import Callable, Coroutine
from dataclasses import dataclass
from typing import Protocol

from connector_app import inbound, lark_supervisor
from connector_app.generated_frame import ConnectorFrameKind
from connector_app.providers import discord_runtime, qq_runtime, slack_account, wecom_runtime
from connector_app.providers.base import ProviderAdapter
from connector_app.providers.dingtalk import DingTalkAdapter
from connector_app.providers.lark import LarkAdapter
from connector_app.providers.lark_identity import keep_bot_identity
from connector_app.providers.telegram import TelegramAdapter
from connector_app.providers.webhook import WebhookAdapter
from connector_app.providers.wechat import WechatAdapter
from connector_app.transport import ConnectorTransport

TELEGRAM_API_ROOT = "https://api.telegram.org"
WECHAT_CREDENTIAL_INVALID = "CHANNEL_PROVIDER_WECHAT_CREDENTIAL_INVALID"
LARK = "lark"
#: Status an account reports through ``AccountContext.recover`` once it is reachable again.
STATE_HEALTHY = "healthy"
#: Status ``AccountContext.degrade`` reports for this account (T-0452).
STATE_DEGRADED = "degraded"

EmitFrame = Callable[[str, dict[str, object]], None]
EmitStatus = Callable[[str], None]
EmitAccountStatus = Callable[[str, str, str, str | None], None]
#: ``(state, error_code)`` about this account alone; see ``frame_io.emit_account_status``.
ReportAccount = Callable[[str, str | None], None]


def _ignore_account_status(_state: str, _error_code: str | None) -> None:
    return None


def _ignore_process_degrade(_error_code: str) -> None:
    return None


def _ignore_process_recover() -> None:
    return None


class Worker(Protocol):
    """Inbound that runs outside the event loop (a third-party SDK's own thread)."""

    def start(self) -> None: ...


@dataclass(frozen=True)
class AccountContext:
    """Everything a builder may use; the connector owns all of it."""

    account_id: str
    secret: str
    transport: ConnectorTransport
    cursor: str
    #: Already validated by ``net_proxy.parse_proxy_url``; ``None`` = system proxy.
    proxy_url: str | None
    forward: inbound.Forward
    #: "This account's inbound / credential is broken": the status names this account
    #: (``provider`` / ``account_id``), so the Host books it on this account's card (T-0452).
    degrade: inbound.Degrade
    sleep: inbound.Sleep
    stopping: asyncio.Event
    report_cursor: inbound.ReportCursor
    #: "This account is reachable again": clears this account's degraded entry. Only ever reports healthy.
    recover: Callable[[], None]
    #: Status that names this account, for inbound that fails per account (Lark workers).
    report_account: ReportAccount = _ignore_account_status
    #: Process-level / identity-type status that is **not** about the inbound connection
    #: (today: Lark's bot identity, ``CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED``). Deliberately
    #: unscoped: the Host's ledger keeps one code per account, so if these carried the account,
    #: the healthy that ends an identity outage would also wipe the inbound side's code (e.g.
    #: ``LARK_CONNECT_FAILED``) and re-enable backfill for an account that still has no inbound.
    process_degrade: inbound.Degrade = _ignore_process_degrade
    #: Unscoped healthy that pairs with :attr:`process_degrade`; same restriction.
    process_recover: Callable[[], None] = _ignore_process_recover


@dataclass(frozen=True)
class Registration:
    adapter: ProviderAdapter
    #: Inbound loop to run as an asyncio task; ``None`` for send-only providers.
    listener: Coroutine[object, object, None] | None = None
    worker: Worker | None = None


Builder = Callable[[AccountContext], Registration | None]


def make_context(
    provider: str,
    account_id: str,
    secret: str,
    transport: ConnectorTransport,
    *,
    cursor: str,
    proxy_url: str | None,
    forward: inbound.Forward,
    degrade: inbound.Degrade,
    sleep: inbound.Sleep,
    stopping: asyncio.Event,
    emit_frame: EmitFrame,
    emit_status: EmitStatus,
    emit_account_status: EmitAccountStatus | None = None,
) -> AccountContext:
    """One account's context; the connector lends its loop plumbing and frame writers.

    ``degrade`` / ``emit_status`` are the connector's unscoped writers. With
    ``emit_account_status`` the account's own ``degrade`` / ``recover`` name the account;
    without it (unit tests wiring a bare context) they fall back to the unscoped writers.
    """

    def process_recover() -> None:
        emit_status(STATE_HEALTHY)

    if emit_account_status is None:
        report_account: ReportAccount = _ignore_account_status
        account_degrade: inbound.Degrade = degrade
        account_recover: Callable[[], None] = process_recover
    else:
        scoped = emit_account_status

        def report_account(state: str, code: str | None) -> None:
            scoped(provider, account_id, state, code)

        def account_degrade(code: str) -> None:
            scoped(provider, account_id, STATE_DEGRADED, code)

        def account_recover() -> None:
            scoped(provider, account_id, STATE_HEALTHY, None)

    return AccountContext(
        account_id=account_id,
        secret=secret,
        transport=transport,
        cursor=cursor,
        proxy_url=proxy_url,
        forward=forward,
        degrade=account_degrade,
        sleep=sleep,
        stopping=stopping,
        report_cursor=cursor_reporter(emit_frame, provider, account_id),
        recover=account_recover,
        report_account=report_account,
        process_degrade=degrade,
        process_recover=process_recover,
    )


def cursor_reporter(emit_frame: EmitFrame, provider: str, account_id: str) -> inbound.ReportCursor:
    """Bind one account to the state frame writer.

    The connector never writes the cursor to disk: it is the untrusted half of this pair,
    and a file it owns is a file it can grow without bound. The Host keeps it and hands
    it back in the next ``start`` frame.
    """

    def report(cursor: str) -> None:
        if not cursor:
            return
        emit_frame(
            ConnectorFrameKind.STATE,
            {
                "schema_version": 1,
                "provider": provider,
                "account_id": account_id,
                "cursor": cursor,
            },
        )

    return report


def _telegram(ctx: AccountContext) -> Registration:
    adapter = TelegramAdapter(ctx.transport, f"{TELEGRAM_API_ROOT}/bot{ctx.secret}")
    listener = inbound.poll_telegram(
        adapter,
        forward=ctx.forward,
        degrade=ctx.degrade,
        recover=ctx.recover,
        sleep=ctx.sleep,
        stopping=ctx.stopping,
    )
    return Registration(adapter, listener)


def _dingtalk(ctx: AccountContext) -> Registration:
    adapter = DingTalkAdapter(ctx.transport, client_id=ctx.account_id, client_secret=ctx.secret)
    print(f"[DingTalk] registering Stream listener account={ctx.account_id}", file=sys.stderr, flush=True)
    listener = inbound.stream_dingtalk(
        adapter,
        forward=ctx.forward,
        degrade=ctx.degrade,
        recover=ctx.recover,
        sleep=ctx.sleep,
        stopping=ctx.stopping,
    )
    return Registration(adapter, listener)


def _lark(ctx: AccountContext) -> Registration:
    # One child process per account: the SDK allows one long connection per interpreter.
    # The adapter stays in this process: the worker only relays raw events, and `normalize`
    # (with `mentioned`) and backfill run here against this account's cached bot identity.
    adapter = LarkAdapter(ctx.transport, ctx.account_id, ctx.secret)

    def inbound_worker() -> Coroutine[object, object, None]:
        return lark_supervisor.supervise(
            app_id=ctx.account_id,
            app_secret=ctx.secret,
            forward=ctx.forward,
            report=ctx.report_account,
            sleep=ctx.sleep,
            stopping=ctx.stopping,
        )

    def bot_identity() -> Coroutine[object, object, None]:
        # Identity, not inbound: stays unscoped (see ``AccountContext.process_degrade``).
        return keep_bot_identity(
            adapter.load_bot_identity,
            degrade=ctx.process_degrade,
            recover=ctx.process_recover,
            sleep=ctx.sleep,
            stopping=ctx.stopping,
        )

    return Registration(adapter, _run_together(inbound_worker, bot_identity))


async def _run_together(*loops: Callable[[], Coroutine[object, object, None]]) -> None:
    """One listener task for several loops of the same account; cancelling it stops them all.

    Factories rather than coroutine objects: a task cancelled before its first step would
    otherwise leave the inner coroutines created but never awaited.
    """
    async with asyncio.TaskGroup() as group:
        for loop in loops:
            group.create_task(loop())


def _wechat(ctx: AccountContext) -> Registration | None:
    """WeChat's secret is a JSON blob: the QR scan also hands back the account's IDC endpoint.

    Talking to the wrong endpoint means a connection that looks healthy and never delivers,
    so an unreadable blob is reported rather than silently skipped. The blob is written by
    ``src-tauri/src/channel/wechat_commands.rs``.
    """
    try:
        credential = json.loads(ctx.secret)
        bot_token = credential["bot_token"]
        base_url = credential.get("base_url", "")
    except (json.JSONDecodeError, TypeError, KeyError, AttributeError):
        ctx.degrade(WECHAT_CREDENTIAL_INVALID)
        return None
    if not isinstance(bot_token, str) or not bot_token:
        ctx.degrade(WECHAT_CREDENTIAL_INVALID)
        return None
    adapter = WechatAdapter(
        ctx.transport,
        bot_id=ctx.account_id,
        bot_token=bot_token,
        base_url=base_url if isinstance(base_url, str) else "",
        cursor=ctx.cursor,
    )
    listener = inbound.poll_wechat(
        adapter,
        forward=ctx.forward,
        degrade=ctx.degrade,
        recover=ctx.recover,
        sleep=ctx.sleep,
        stopping=ctx.stopping,
        report_cursor=ctx.report_cursor,
    )
    return Registration(adapter, listener)


def _discord(ctx: AccountContext) -> Registration:
    adapter, listener = discord_runtime.build(
        token=ctx.secret,
        transport=ctx.transport,
        proxy_url=ctx.proxy_url,
        forward=ctx.forward,
        degrade=ctx.degrade,
        recover=ctx.recover,
        sleep=ctx.sleep,
        stopping=ctx.stopping,
    )
    return Registration(adapter, listener)


def _slack(ctx: AccountContext) -> Registration | None:
    built = slack_account.from_context(ctx)
    return Registration(*built) if built is not None else None


def _webhook(ctx: AccountContext) -> Registration:
    # No listener: a webhook has no dial-out inbound path, so it can only be replied to. It
    # still needs an adapter, or every delivery to it fails as an unknown account. Its
    # "secret" is the receiving URL the other system handed out.
    return Registration(WebhookAdapter(ctx.transport, ctx.secret))


BUILDERS: dict[str, Builder] = {
    "telegram": _telegram,
    "dingtalk": _dingtalk,
    LARK: _lark,
    "wechat": _wechat,
    "discord": _discord,
    # QQ: AppID as ``account_id``, AppSecret as the secret (one keyring slot, like DingTalk).
    "qq": lambda ctx: Registration(*qq_runtime.from_context(ctx)),
    # WeCom: Bot ID as ``account_id``; ``ctx.recover`` clears degraded after a reconnect.
    wecom_runtime.PROVIDER_SLUG: lambda ctx: Registration(*wecom_runtime.from_context(ctx)),
    # Slack: Socket Mode; an unreadable credential degrades and registers nothing.
    "slack": _slack,
    "webhook": _webhook,
}


def register(provider: str, ctx: AccountContext) -> Registration | None:
    """The account's registration; ``None`` for an unknown provider or a refused credential."""
    builder = BUILDERS.get(provider)
    return builder(ctx) if builder is not None else None
