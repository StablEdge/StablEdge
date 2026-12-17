"""飞书会话历史补拉：一个 ``backfill`` 控制帧 → 若干 inbound 帧 + 恰好一个结果帧。

只按请求里的 ``since_ms`` 拉。这个值是宿主在发帧那一刻定下的，之后实时消息再怎么推进宿主的游标
也不影响本次补拉——否则一次补拉做到一半，起点被实时消息挪到"现在"，中间那段就永远补不回来。

接口：``GET /im/v1/messages?container_id_type=chat&container_id=<chat>&start_time=<秒>
&sort_type=ByCreateTimeAsc&page_size=50[&page_token=..]``。翻页只换 ``page_token``，其余参数不变。

已知限制（docs/渠道接入名单与API.md 飞书段）：chat 容器只返回根消息，话题里的回复补不回来；
保密群返回 231203。
"""

import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from urllib.parse import urlencode

from connector_app.generated_backfill_request import CHANNEL_BACKFILL_MAX_PAGES_LIMIT, ChannelBackfillRequest
from connector_app.generated_backfill_result import ChannelBackfillResult, ChannelBackfillStatus
from connector_app.generated_inbound import ChannelInboundEvent
from connector_app.providers import lark_constants as lc
from connector_app.providers import lark_inbound
from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.lark_diag import trace
from connector_app.providers.lark_rate import is_rate_limited
from connector_app.transport import TransportResponse

#: 发一页请求；``None`` 表示连 tenant token 都拿不到。
FetchPage = Callable[[str], Awaitable[TransportResponse | None]]
#: 把一条规范化好的事件上送（附件下载完才返回，保证结果帧排在所有 inbound 帧之后）。
EmitEvent = Callable[[ChannelInboundEvent], Awaitable[None]]
#: 列表接口的一条 → 入站事件；本机器人的消息等应丢弃的抛 ProviderPayloadError。
Normalize = Callable[[dict[str, object]], ChannelInboundEvent]


@dataclass
class _Progress:
    emitted: int = 0
    max_create_time_ms: int | None = None

    def saw(self, item: dict[str, object]) -> None:
        stamp = lark_inbound.parse_ms(item.get("create_time"))
        if stamp is not None and (self.max_create_time_ms is None or stamp > self.max_create_time_ms):
            self.max_create_time_ms = stamp


def page_endpoint(chat_id: str, since_ms: int, page_token: str | None) -> str:
    query: list[tuple[str, str]] = [
        ("container_id_type", lc.CONTAINER_CHAT),
        ("container_id", chat_id),
        # 秒级、向下取整：同一秒里 since 之前的几条会再来一次，由宿主按 trigger_id 去重。
        ("start_time", str(since_ms // 1000)),
        ("sort_type", lc.SORT_ASC),
        ("page_size", str(lc.HISTORY_PAGE_SIZE)),
    ]
    if page_token:
        query.append(("page_token", page_token))
    return f"{lc.API_ROOT}{lc.PATH_MESSAGES}?{urlencode(query)}"


def classify(response: TransportResponse | None) -> tuple[str, bool] | None:
    """``(error_code, retryable)``；成功返回 ``None``。"""
    if response is None:
        return lc.AUTH_FAILED, False
    code = response.body.get("code")
    if 200 <= response.status < 300 and code == 0:
        return None
    if code in lc.PERMISSION_CODES:
        return lc.BACKFILL_SCOPE_MISSING, False
    if code == lc.SECRET_CHAT_CODE:
        return lc.BACKFILL_SECRET_CHAT, False
    if code == lc.BOT_NOT_IN_CHAT_CODE:
        return lc.BACKFILL_BOT_NOT_IN_CHAT, False
    if is_rate_limited(response):
        return lc.BACKFILL_RATE_LIMITED, True
    return lc.BACKFILL_FAILED, response.status >= lc.HTTP_SERVER_ERROR


def _result(
    request: ChannelBackfillRequest,
    progress: _Progress,
    failure: tuple[str, bool] | None,
    *,
    truncated: bool = False,
) -> ChannelBackfillResult:
    result: ChannelBackfillResult = {
        "schema_version": 1,
        "request_id": request["request_id"],
        "account_id": request["account_id"],
        "peer_id": request["peer_id"],
        "status": ChannelBackfillStatus.COMPLETED if failure is None else ChannelBackfillStatus.FAILED,
        "fetched_count": progress.emitted,
        "retryable": failure[1] if failure is not None else False,
        "completed_at": int(time.time() * 1000),
    }
    if progress.max_create_time_ms is not None:
        result["max_create_time_ms"] = progress.max_create_time_ms
    if failure is not None:
        result["error_code"] = failure[0]
    if truncated:
        result["truncated"] = True
    return result


async def run(
    request: ChannelBackfillRequest,
    *,
    fetch_page: FetchPage,
    normalize: Normalize,
    emit: EmitEvent,
) -> ChannelBackfillResult:
    """拉完（或拉到 ``max_pages``）后返回结果；失败也返回结果，不抛异常。

    翻满页数而平台仍说 ``has_more``（并给了下一页 token）时带 ``truncated=true``：宿主据此再拉一轮。
    """
    progress = _Progress()
    page_token: str | None = None
    pages = max(1, min(request["max_pages"], CHANNEL_BACKFILL_MAX_PAGES_LIMIT))
    for _ in range(pages):
        endpoint = page_endpoint(request["peer_id"], request["since_ms"], page_token)
        response = await fetch_page(endpoint)
        failure = classify(response)
        if failure is not None:
            if response is not None:
                trace(f"backfill rejected status={response.status} code={response.body.get('code')}")
            return _result(request, progress, failure)
        assert response is not None
        data = response.body.get("data")
        data = data if isinstance(data, dict) else {}
        items = data.get("items")
        for item in items if isinstance(items, list) else []:
            if not isinstance(item, dict):
                continue
            progress.saw(item)
            try:
                event = normalize(item)
            except ProviderPayloadError:
                # 本机器人的消息、已删除的、缺字段的：照样计入 max_create_time，但不上送。
                continue
            await emit(event)
            progress.emitted += 1
        next_token = data.get("page_token")
        if data.get("has_more") is not True or not isinstance(next_token, str) or not next_token:
            break
        page_token = next_token
    else:
        # 没有 break：每一页都说还有，页数却用完了。
        return _result(request, progress, None, truncated=True)
    return _result(request, progress, None)
