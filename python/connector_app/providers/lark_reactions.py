"""飞书的"处理中"状态：在对方那条消息上挂一个表情。

飞书机器人没有输入态接口，一轮又常跑一分钟以上，这段时间在对方眼里和"机器人挂了"
一样。表情回复是唯一看得见的信号：开始时挂 ``Typing``，结束时摘掉；失败再补一个
``CrossMark``。成功不挂任何东西——回复本身就是成功的信号，而飞书的表情是消息下方一枚
显眼的徽章，每条都挂一个"完成"只会刷屏。

一切失败都吞掉：它没有内容，挂不上也不该拖住回复或变成一次失败投递。
"""

from collections import OrderedDict
from collections.abc import Awaitable, Callable

from connector_app.transport import TransportResponse

REACTION_IN_PROGRESS = "Typing"
REACTION_FAILED = "CrossMark"
#: 删表情要用添加时拿到的 reaction_id。正常路径一结束就出表；上限只防删除失败时无限增长。
MAX_PENDING = 256

#: ``(method, endpoint, body)`` → 带上 tenant token 发出的请求；拿不到 token 时为 ``None``。
LarkCall = Callable[[str, str, dict[str, object]], Awaitable[TransportResponse | None]]


class ProcessingReactions:
    def __init__(self, call: LarkCall, api_root: str) -> None:
        self._call = call
        self._api_root = api_root
        self._pending: OrderedDict[str, str] = OrderedDict()

    async def start(self, message_id: str) -> None:
        if message_id in self._pending:
            return
        reaction_id = await self._add(message_id, REACTION_IN_PROGRESS)
        if not reaction_id:
            return
        self._pending[message_id] = reaction_id
        while len(self._pending) > MAX_PENDING:
            self._pending.popitem(last=False)

    async def finish(self, message_id: str, *, failed: bool) -> None:
        reaction_id = self._pending.get(message_id)
        if reaction_id:
            endpoint = f"{self._endpoint(message_id)}/{reaction_id}"
            if not _succeeded(await self._safe_call("DELETE", endpoint, {})):
                # 摘不掉就别再叠一个：同时挂着"处理中"和"失败"，对方读不出到底是哪种。
                return
            self._pending.pop(message_id, None)
        if failed:
            await self._add(message_id, REACTION_FAILED)

    async def _add(self, message_id: str, emoji_type: str) -> str | None:
        response = await self._safe_call(
            "POST",
            self._endpoint(message_id),
            {"reaction_type": {"emoji_type": emoji_type}},
        )
        if not _succeeded(response) or response is None:
            return None
        data = response.body.get("data")
        reaction_id = data.get("reaction_id") if isinstance(data, dict) else None
        return reaction_id if isinstance(reaction_id, str) and reaction_id else None

    async def _safe_call(self, method: str, endpoint: str, body: dict[str, object]) -> TransportResponse | None:
        try:
            return await self._call(method, endpoint, body)
        except Exception:
            return None

    def _endpoint(self, message_id: str) -> str:
        return f"{self._api_root}/im/v1/messages/{message_id}/reactions"


def _succeeded(response: TransportResponse | None) -> bool:
    return response is not None and 200 <= response.status < 300 and response.body.get("code") == 0
