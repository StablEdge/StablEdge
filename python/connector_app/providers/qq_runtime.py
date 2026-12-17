"""Wire one QQ bot account: token client, adapter and gateway listener.

Split out so the control plane only learns "here is an adapter and a listener", the same shape
as every other provider. :func:`from_context` takes the registry's ``AccountContext`` as is, so
registering it in ``providers/registry.py`` is one row in ``BUILDERS``::

    "qq": lambda ctx: Registration(*qq_runtime.from_context(ctx)),

(``Registration`` is ``(adapter, listener)``). ``account_id`` is the AppID and the secret is the AppSecret (one keyring
slot, like DingTalk). ``proxy_url`` is the account's validated route (``None`` = system proxy);
the gateway socket goes through ``net_proxy.open_websocket`` like Discord's, and the HTTP side
already rides the transport the connector built for that route.
"""

import asyncio
from collections.abc import Awaitable, Callable, Coroutine
from typing import Protocol, cast

from connector_app import net_proxy
from connector_app.inbound import SocketFactory, StreamSocket
from connector_app.providers.qq import QQAdapter
from connector_app.qq_gateway import stream_qq
from connector_app.transport import ConnectorTransport


class AccountContextLike(Protocol):
    """The ``AccountContext`` fields QQ reads; structural so this module needs no registry import."""

    account_id: str
    secret: str
    transport: ConnectorTransport
    proxy_url: str | None
    forward: Callable[[dict[str, object]], None]
    degrade: Callable[[str], None]
    recover: Callable[[], None]
    sleep: Callable[[float], Awaitable[None]]
    stopping: asyncio.Event


def from_context(ctx: AccountContextLike) -> tuple[QQAdapter, Coroutine[object, object, None]]:
    """Builder with the ``BUILDERS`` element signature (minus the ``Registration`` wrapper)."""
    return build(
        app_id=ctx.account_id,
        app_secret=ctx.secret,
        transport=ctx.transport,
        proxy_url=ctx.proxy_url,
        forward=ctx.forward,
        degrade=ctx.degrade,
        recover=ctx.recover,
        sleep=ctx.sleep,
        stopping=ctx.stopping,
    )


def build(
    *,
    app_id: str,
    app_secret: str,
    transport: ConnectorTransport,
    forward: Callable[[dict[str, object]], None],
    degrade: Callable[[str], None],
    sleep: Callable[[float], Awaitable[None]],
    stopping: asyncio.Event,
    proxy_url: str | None = None,
    connect: SocketFactory | None = None,
    recover: Callable[[], None] = lambda: None,
) -> tuple[QQAdapter, Coroutine[object, object, None]]:
    adapter = QQAdapter(transport, app_id, app_secret)
    listener = stream_qq(
        adapter.api,
        forward=forward,
        degrade=degrade,
        sleep=sleep,
        stopping=stopping,
        connect=connect or websocket_connector(proxy_url),
        recover=recover,
    )
    return adapter, listener


def websocket_connector(proxy_url: str | None) -> SocketFactory:
    """Gateway socket factory on the account's route (explicit proxy, else the system's).

    Same shape as Discord's ``websocket_connector``: both dial through ``net_proxy.open_websocket``
    so a proxy setting means the same thing for every provider.
    """
    route = proxy_url or None

    async def connect(url: str) -> StreamSocket:
        return cast(StreamSocket, await net_proxy.open_websocket(url, route))

    return connect
