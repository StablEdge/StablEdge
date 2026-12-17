"""Bring one WeCom AI bot account up: adapter + long-connection listener, sharing one session.

:func:`from_context` has the shape of a ``providers/registry.py`` builder: it takes the account
context and returns ``(adapter, listener)``. The registry row is::

    "wecom": lambda ctx: Registration(*wecom_runtime.from_context(ctx)),

The proxy is already resolved by the connector: ``ctx.proxy_url`` was validated by
``net_proxy.parse_proxy_url`` (a bad URL never reaches here, the account is reported as
``CHANNEL_PROXY_URL_INVALID`` instead) and ``ctx.transport`` was built on that route, so the
adapter's downloads use it as is. The long connection dials through ``net_proxy.open_websocket``.

``ctx.recover`` reports the account healthy again once the connection recovers, clearing the
degraded state the listener raised.

Admission, pairing, remote commands and audit stay in the Host's channel layer; nothing here
looks at who sent a message.
"""

import asyncio
from collections.abc import Callable, Coroutine
from typing import Protocol

from connector_app import inbound
from connector_app.providers.wecom import WecomAdapter
from connector_app.providers.wecom_constants import PROVIDER_SLUG
from connector_app.providers.wecom_session import WecomSession
from connector_app.transport import ConnectorTransport
from connector_app.wecom_stream import stream_wecom

__all__ = ["PROVIDER_SLUG", "WecomContext", "from_context"]

Listener = Coroutine[object, object, None]


class WecomContext(Protocol):
    """The registry ``AccountContext`` fields a WeCom account reads (structural, no registry import)."""

    account_id: str
    secret: str
    transport: ConnectorTransport
    #: Already validated by ``net_proxy.parse_proxy_url``; ``None`` = system proxy.
    proxy_url: str | None
    forward: inbound.Forward
    degrade: inbound.Degrade
    recover: Callable[[], None]
    sleep: inbound.Sleep
    stopping: asyncio.Event


def from_context(ctx: WecomContext) -> tuple[WecomAdapter, Listener]:
    """``account_id`` is the Bot ID, ``secret`` the bot's Secret."""
    session = WecomSession()
    adapter = WecomAdapter(ctx.transport, session)
    listener = stream_wecom(
        session,
        bot_id=ctx.account_id,
        secret=ctx.secret,
        forward=ctx.forward,
        degrade=ctx.degrade,
        recover=ctx.recover,
        sleep=ctx.sleep,
        stopping=ctx.stopping,
        proxy_url=ctx.proxy_url,
    )
    return adapter, listener
