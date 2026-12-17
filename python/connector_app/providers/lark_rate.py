"""飞书限流：认出限流响应；发送路径原地退避重试一次，补拉路径交还宿主。

飞书的限流有两种样子：HTTP 429，或 HTTP 400 带业务码（230020 消息频控、99991400 通用频控）。
只认 429 会把后一种当成永久失败，宿主就不再重试，回复直接丢了。

发送带 ``uuid``（宿主 dedupe_key），所以原地重试不会在会话里多出一条。
"""

import asyncio
from collections.abc import Awaitable, Callable

from connector_app.providers import lark_constants as lc
from connector_app.transport import TransportResponse

Call = Callable[[], Awaitable[TransportResponse | None]]
Sleep = Callable[[float], Awaitable[None]]

#: 退避用的 sleep；测试换成记录秒数的假 sleep，不真睡。
_sleep: Sleep = asyncio.sleep


def is_rate_limited(response: TransportResponse | None) -> bool:
    if response is None:
        return False
    return response.status == lc.HTTP_TOO_MANY_REQUESTS or response.body.get("code") in lc.RATE_LIMIT_CODES


async def with_backoff(call: Call, sleep: Sleep | None = None) -> TransportResponse | None:
    """调一次；被限流就等 ``SEND_RATE_LIMIT_BACKOFF_SECONDS`` 再调一次，结果原样交回。"""
    response = await call()
    if not is_rate_limited(response):
        return response
    await (sleep or _sleep)(lc.SEND_RATE_LIMIT_BACKOFF_SECONDS)
    return await call()
