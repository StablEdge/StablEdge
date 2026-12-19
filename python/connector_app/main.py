"""Host-supervised Connector Sidecar: control plane plus provider adapters.

Wire contract (``protocol/channel-v1``):

* stdin  — one ``ConnectorControl`` per line: ``start`` / ``health`` / ``stop`` / ``attach`` /
  ``deliver`` / ``backfill``.
* stdout — one ``ConnectorFrame`` per line: ``status`` / ``inbound`` / ``ack`` /
  ``attachment`` / ``state`` / ``backfill``.

Attachment bytes travel as base64 chunk frames in both directions (see
:mod:`connector_app.attachments`), always **before** the message that references them.

The very first stdout line after ``start`` must be a healthy ``status`` frame: the Host
blocks on it as the readiness signal. Nothing else may be written to stdout — it is a
protocol stream, not a log.

Credentials arrive inside the ``start`` frame and stay in memory only. They are never
echoed into frames, exceptions or ``repr`` output, because the Host discards stderr and
any leak would land in a user-visible log.

Inbound events are **not** filtered here: every normalised message goes up as a frame and
the Host alone decides whether it may reach the agent. This process is the untrusted half
of the pair, so its opinion was never the security boundary — and keeping a copy of the
allowlist here actively broke two things. Nobody could complete setup, because a user
cannot read their own chat id anywhere in the chat client, so the Host had to see the
first (still unauthorised) message in order to offer "allow this conversation". And once
running, the copy was a snapshot from the ``start`` frame, so approving someone in
settings did nothing until the connector was restarted.

Module split: stdout frame writing lives in :mod:`connector_app.frame_io`, stdin control
dispatch in :mod:`connector_app.control_loop`, the packaging self-check in
:mod:`connector_app.self_check`. This module keeps the account lifecycle (:class:`Connector`)
and the process entry points; ``emit_frame`` / ``emit_status`` stay importable from here.
"""

# First thing, before any other import: on Linux the host overrode ``TMPDIR`` so the
# PyInstaller bootloader unpacks under the local app dir; put the user's value back.
from connector_app.onefile_tmpdir import restore_tmpdir

restore_tmpdir()

import asyncio
import sys
from collections.abc import Coroutine
from typing import cast

from connector_app import (
    attachments,
    backfill,
    control_loop,
    inbound,
    lark_worker,
    net_proxy,
    operations,
    self_check,
)
from connector_app.frame_io import ack_failed as _ack_failed
from connector_app.frame_io import emit_account_status, emit_frame, emit_status
from connector_app.frame_io import force_utf8_stdio as _force_utf8_stdio
from connector_app.generated_ack import ChannelOutboundAck
from connector_app.generated_frame import ConnectorFrameKind
from connector_app.generated_inbound import ChannelInboundEvent
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers import registry
from connector_app.providers.base import EmitEvent, ProviderAdapter, ProviderPayloadError
from connector_app.transport import ConnectorTransport, HttpxTransport

__all__ = ["Account", "Connector", "emit_account_status", "emit_frame", "emit_status", "run", "serve"]

#: Status state for a degraded account or process (``ConnectorLifecycleState.DEGRADED``).
STATE_DEGRADED = "degraded"


class Account:
    """One configured provider account and the adapter that speaks its protocol."""

    def __init__(self, account_id: str, adapter: ProviderAdapter) -> None:
        self.account_id = account_id
        self.adapter = adapter


class Connector:
    def __init__(self, transport: ConnectorTransport | None = None) -> None:
        self._accounts: dict[str, Account] = {}
        self._tasks: list[asyncio.Task[None]] = []
        self._started = False
        self._stopping = asyncio.Event()
        # Injectable so tests can drive the whole control plane without a socket.
        self._transport = transport
        #: Bytes the Host streamed in with `attach`, waiting for the `deliver` that names them.
        self._outbound = attachments.OutboundBuffer()
        #: Inbound downloads in flight; kept so `stop` does not leave them writing frames.
        self._fetches: list[asyncio.Task[None]] = []

    def start(self, payload: dict[str, object]) -> None:
        accounts = payload.get("accounts")
        if not isinstance(accounts, list):
            accounts = []
        for entry in accounts:
            if not isinstance(entry, dict):
                continue
            provider = entry.get("provider")
            account_id = entry.get("account_id")
            secret = entry.get("secret")
            if not isinstance(provider, str) or not isinstance(account_id, str) or not isinstance(secret, str):
                continue
            cursor = entry.get("cursor")
            try:
                proxy_url = net_proxy.parse_proxy_url(entry.get("proxy_url"))
            except net_proxy.ProxyConfigError as error:
                # Never fall back to a direct connection the user did not ask for. The account
                # is known, so the status names it (T-0452): its card shows why it is down.
                emit_account_status(provider, account_id, STATE_DEGRADED, str(error))
                continue
            self._register(
                provider,
                account_id,
                secret,
                # One transport per account: each may route through its own proxy.
                self._transport or HttpxTransport(client_options=net_proxy.httpx_options(proxy_url)),
                cursor=cursor if isinstance(cursor, str) else "",
                proxy_url=proxy_url,
            )
        self._started = True

    def _register(
        self,
        provider: str,
        account_id: str,
        secret: str,
        transport: ConnectorTransport,
        *,
        cursor: str = "",
        proxy_url: str | None = None,
    ) -> None:
        """Attach one account's adapter and whatever keeps its inbound flowing.

        What each provider needs lives in :mod:`connector_app.providers.registry`; this method
        only runs the result. ``cursor`` is the Host's copy of the provider's own resume
        marker; only providers whose protocol has one use it.
        """
        context = registry.make_context(
            provider,
            account_id,
            secret,
            transport,
            cursor=cursor,
            proxy_url=proxy_url,
            forward=self._forwarder(account_id),
            degrade=self._degrade,
            sleep=self._sleep,
            stopping=self._stopping,
            emit_frame=emit_frame,
            emit_status=emit_status,
            emit_account_status=emit_account_status,
        )
        registration = registry.register(provider, context)
        if registration is None:
            return
        self._accounts[account_id] = Account(account_id, registration.adapter)
        if registration.listener is not None:
            self._spawn_listener(registration.listener)
        if registration.worker is not None:
            registration.worker.start()

    def _spawn_listener(self, coroutine: Coroutine[object, object, None]) -> None:
        task = asyncio.create_task(coroutine)
        task.add_done_callback(self._listener_done)
        self._tasks.append(task)

    @staticmethod
    def _listener_done(task: asyncio.Task[None]) -> None:
        if task.cancelled():
            return
        error = task.exception()
        if error is not None:
            print(
                f"[connector] provider listener exited: {type(error).__name__}",
                file=sys.stderr,
                flush=True,
            )

    def _degrade(self, error_code: str) -> None:
        """Unscoped degraded: only for failures no single account owns (see ``process_degrade``).

        Per-account failures go through ``AccountContext.degrade``, which names the account.
        """
        emit_status(STATE_DEGRADED, error_code)

    def _forwarder(self, account_id: str) -> inbound.Forward:
        """Bind one account to the frame writer; listeners only ever hand back a payload."""

        def forward(payload: dict[str, object]) -> None:
            account = self._accounts.get(account_id)
            if account is not None:
                self._forward(account, payload)

        return forward

    def _forward(self, account: Account, update: dict[str, object]) -> None:
        try:
            event = account.adapter.normalize(update, account_id=account.account_id)
        except ProviderPayloadError:
            # Malformed or oversized updates are dropped: the cursor already advanced, so
            # they will not be re-fetched forever.
            return
        refs = account.adapter.pending_attachments(event)
        if not refs:
            emit_frame(ConnectorFrameKind.INBOUND, attachments.wire_event(event, []))
            return
        # Downloading blocks on the network, and this runs on the listener's callback path;
        # doing it inline would stall every later event behind one slow image.
        task = asyncio.create_task(
            attachments.forward_with_attachments(
                event=event,
                refs=refs,
                fetch=account.adapter.fetch_attachment,
                emit=emit_frame,
                describe=account.adapter.describe_attachment,
            )
        )
        self._fetches.append(task)
        self._fetches = [pending for pending in self._fetches if not pending.done()]

    async def backfill(self, payload: dict[str, object]) -> None:
        """补拉一个会话；结果帧总会发，且排在它统计过的所有 inbound 帧之后（见 :mod:`backfill`）。"""

        def adapter_for(account_id: str) -> ProviderAdapter | None:
            account = self._accounts.get(account_id)
            return account.adapter if account is not None else None

        await backfill.handle(
            payload,
            adapter_for=adapter_for,
            emit_event=self._emitter,
            emit_frame=emit_frame,
        )

    @staticmethod
    def _emitter(adapter: ProviderAdapter) -> EmitEvent:
        """补拉用的上送：与实时路径同一套附件处理，但就地等它发完，保证顺序。"""

        async def emit(event: ChannelInboundEvent) -> None:
            refs = adapter.pending_attachments(event)
            if not refs:
                emit_frame(ConnectorFrameKind.INBOUND, attachments.wire_event(event, []))
                return
            await attachments.forward_with_attachments(
                event=event,
                refs=refs,
                fetch=adapter.fetch_attachment,
                emit=emit_frame,
                describe=adapter.describe_attachment,
            )

        return emit

    def attach(self, payload: dict[str, object]) -> None:
        self._outbound.accept(payload)

    async def deliver(self, payload: dict[str, object]) -> None:
        account_id = payload.get("account_id")
        account = self._accounts.get(account_id) if isinstance(account_id, str) else None
        if account is None:
            emit_frame(ConnectorFrameKind.ACK, _ack_failed(payload, "CHANNEL_ACCOUNT_UNKNOWN"))
            return
        try:
            ack = await self._send(account, cast(ChannelOutboundRequest, payload))
        except Exception:
            ack = cast(
                ChannelOutboundAck,
                _ack_failed(payload, "CHANNEL_PROVIDER_TRANSPORT_FAILED", retryable=True),
            )
        emit_frame(ConnectorFrameKind.ACK, dict(ack))

    async def _send(self, account: Account, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        """Route one delivery: an attachment goes out as its own message, text as text.

        The split is the provider's, not ours: no supported provider lets a text body and a
        file share one message, so the Host always sends them as two deliveries.
        """
        if request.get("operation") == "typing":
            return await operations.signal_typing(account.adapter, request)
        if request.get("operation") == "edit":
            return await operations.edit(account.adapter, request)
        refs = request.get("attachment_refs")
        refs = [ref for ref in refs if isinstance(ref, str)] if isinstance(refs, list) else []
        if not refs:
            return await account.adapter.send(request)
        pending = self._outbound.take(refs)
        if not pending:
            # The `attach` frames never arrived (or were refused); saying so beats sending an
            # empty message that looks like the agent had nothing to deliver.
            return cast(
                ChannelOutboundAck,
                _ack_failed(dict(request), "CHANNEL_ATTACHMENT_MISSING"),
            )
        return await account.adapter.send_attachment(request, pending[0])

    async def _sleep(self, seconds: float) -> None:
        """Sleep that wakes immediately on stop, so shutdown never waits out a backoff."""
        try:
            await asyncio.wait_for(self._stopping.wait(), timeout=seconds)
        except TimeoutError:
            return

    async def stop(self) -> None:
        self._stopping.set()
        for task in (*self._tasks, *self._fetches):
            task.cancel()
        self._fetches.clear()
        for task in self._tasks:
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass
        self._tasks.clear()
        # Lark workers are child processes; cancelling their supervisor tasks above already
        # reclaimed them (see ``lark_supervisor``), so a later `start` begins from zero.
        self._accounts.clear()
        self._started = False

    @property
    def started(self) -> bool:
        return self._started


async def serve(connector: Connector | None = None) -> int:
    """Run the stdin control loop until ``stop`` or stdin closes (see :mod:`control_loop`)."""
    # emit_status 在调用时从本模块取：替换 ``main.emit_status`` 仍能拦到控制循环发出的状态帧。
    return await control_loop.dispatch(connector or Connector(), emit_status)


def run() -> int:
    if lark_worker.requested():
        # A frozen connector re-runs itself as one Lark account's inbound worker.
        return lark_worker.run_worker()
    _force_utf8_stdio()
    if self_check.requested():
        # 打包门禁专用：不进入控制循环，不读 stdin，见 connector_app/self_check.py。
        return self_check.run_self_check()
    return asyncio.run(serve())


if __name__ == "__main__":
    raise SystemExit(run())
