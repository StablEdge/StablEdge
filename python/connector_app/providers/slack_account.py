"""Bring up one Slack account: Web API adapter plus its Socket Mode listener, on one route.

Kept out of ``main.py`` so the control plane only learns "here is an adapter and a listener",
the same shape as every other provider. :func:`from_context` takes the registry's
``AccountContext`` as is, so registering it in ``providers/registry.py`` is one row in
``BUILDERS``. The proxy is already decided (``ctx.proxy_url`` and a transport built for it);
what can still be wrong is the credential, and that is reported as one degraded status here
instead of a listener that silently never connects. ``ctx.recover`` clears that status once
Socket Mode says ``hello`` again.
"""

import asyncio
from collections.abc import Callable, Coroutine
from typing import Protocol

from connector_app import inbound, net_proxy
from connector_app.providers import slack_api, slack_socket
from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.slack import SlackAdapter
from connector_app.transport import ConnectorTransport


class SlackContext(Protocol):
    """The ``AccountContext`` fields Slack reads; structural so this module needs no registry import."""

    secret: str
    transport: ConnectorTransport
    proxy_url: str | None
    forward: inbound.Forward
    degrade: inbound.Degrade
    recover: Callable[[], None]
    sleep: inbound.Sleep
    stopping: asyncio.Event


def from_context(
    ctx: SlackContext, *, connect: slack_socket.Connect | None = None
) -> tuple[SlackAdapter, Coroutine[object, object, None]] | None:
    """The account's adapter and listener, or ``None`` after reporting an unreadable credential.

    ``connect`` replaces the real websocket dialer in tests.
    """
    try:
        app_token, bot_token = slack_api.parse_credential(ctx.secret)
    except ProviderPayloadError as error:
        ctx.degrade(str(error))
        return None
    slack_api.trace(f"starting socket mode via {net_proxy.describe(ctx.proxy_url)}")
    adapter = SlackAdapter(ctx.transport, app_token=app_token, bot_token=bot_token)
    listener = slack_socket.run(
        adapter,
        forward=ctx.forward,
        degrade=ctx.degrade,
        recover=ctx.recover,
        sleep=ctx.sleep,
        stopping=ctx.stopping,
        connect=connect or slack_socket.websocket_factory(ctx.proxy_url),
    )
    return adapter, listener
