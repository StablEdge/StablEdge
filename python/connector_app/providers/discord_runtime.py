"""Wire one Discord account: REST client, adapter and gateway listener, all on one route.

Split from ``main.py`` so the control plane only learns "here is an adapter and a listener",
the same shape as every other provider.
"""

import asyncio
from collections.abc import Awaitable, Callable, Coroutine

from connector_app.providers.discord import DiscordAdapter
from connector_app.providers.discord_gateway import (
    Connect,
    GatewayHooks,
    GatewayState,
    run_gateway,
    websocket_connector,
)
from connector_app.providers.discord_rest import DiscordRest
from connector_app.transport import ConnectorTransport


def build(
    *,
    token: str,
    transport: ConnectorTransport,
    proxy_url: str | None,
    forward: Callable[[dict[str, object]], None],
    degrade: Callable[[str], None],
    sleep: Callable[[float], Awaitable[None]],
    stopping: asyncio.Event,
    connect: Connect | None = None,
    recover: Callable[[], None] = lambda: None,
) -> tuple[DiscordAdapter, Coroutine[object, object, None]]:
    rest = DiscordRest(transport, token)
    adapter = DiscordAdapter(rest)

    def on_ready(user_id: str) -> None:
        # Mentions and self-message filtering both need to know who "we" are.
        adapter.bot_user_id = user_id

    hooks = GatewayHooks(
        forward=forward, degrade=degrade, on_ready=on_ready, sleep=sleep, stopping=stopping, recover=recover
    )
    listener = run_gateway(token, rest, connect or websocket_connector(proxy_url), hooks, GatewayState())
    return adapter, listener
