"""连上后取一次机器人身份（``/bot/v3/info``），取不到就上报、退避重试，直到取到或进程停止。

为什么单独成一个后台任务：``normalize`` 是同步的、跑在帧路径上，不能在里面联网；而
``mentioned`` 与"是不是本机器人自己发的"都要用到机器人 open_id。取不到时群消息不带
``mentioned``，宿主按失败关闭处理（群里不跑远端对话），所以必须让用户在账号状态里看到原因：
经现有的 ``degrade`` 通道报 ``CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED``，取到后经 ``recover`` 清掉。
"""

import asyncio
from collections.abc import Awaitable, Callable

from connector_app.providers import lark_constants as lc


async def keep_bot_identity(
    load: Callable[[], Awaitable[bool]],
    *,
    degrade: Callable[[str], None],
    recover: Callable[[], None],
    sleep: Callable[[float], Awaitable[None]],
    stopping: asyncio.Event,
) -> None:
    reported = False
    attempt = 0
    while not stopping.is_set():
        try:
            loaded = await load()
        except Exception:
            loaded = False
        if loaded:
            if reported:
                # 只清自己报过的错：没报过就发 healthy，会把别处（如 SDK 缺失）的降级状态抹掉。
                recover()
            return
        if not reported:
            degrade(lc.BOT_INFO_FAILED)
            reported = True
        delays = lc.BOT_INFO_RETRY_DELAYS
        await sleep(delays[attempt] if attempt < len(delays) else lc.BOT_INFO_SLOW_RETRY_SECONDS)
        attempt += 1
