"""``backfill`` 控制帧：解析请求、交给账号的 adapter，最后回一个 kind=backfill 结果帧。

补拉出的每条消息按普通 inbound 帧上送（带附件的先发附件块），全部发完才发结果帧——宿主据结果
决定是否推进游标，所以结果帧绝不能抢在它统计过的消息前面。

宿主对任何 provider 都按失败关闭处理补拉：账号不存在、provider 不支持、请求形状不对，都回一个
``failed`` 结果，而不是不回（不回的话宿主分不清"还在拉"和"已经丢了"）。
"""

from collections.abc import Callable
from typing import cast

from connector_app.generated_backfill_request import ChannelBackfillRequest
from connector_app.generated_backfill_result import ChannelBackfillResult
from connector_app.generated_frame import ConnectorFrameKind
from connector_app.providers.base import EmitEvent, ProviderAdapter, backfill_failed

BACKFILL_INVALID = "CHANNEL_BACKFILL_INVALID"
ACCOUNT_UNKNOWN = "CHANNEL_ACCOUNT_UNKNOWN"
#: 补拉过程中 adapter 意外抛错（本地 bug）；与平台拒绝区分开。
BACKFILL_CRASHED = "CHANNEL_PROVIDER_TRANSPORT_FAILED"
_STRING_FIELDS = ("request_id", "account_id", "peer_id")
_INTEGER_FIELDS = ("since_ms", "max_pages")
_MIN_PAGES = 1

EmitFrame = Callable[[str, dict[str, object]], None]


def parse_request(payload: dict[str, object]) -> ChannelBackfillRequest | None:
    """形状对得上 ``ChannelBackfillRequest`` 才返回；宿主是可信方，但帧仍是跨进程输入。"""
    if payload.get("schema_version") != 1:
        return None
    for name in _STRING_FIELDS:
        value = payload.get(name)
        if not isinstance(value, str) or not value.strip():
            return None
    for name in _INTEGER_FIELDS:
        value = payload.get(name)
        if not isinstance(value, int) or isinstance(value, bool) or value < 0:
            return None
    max_pages = payload.get("max_pages")
    if not isinstance(max_pages, int) or max_pages < _MIN_PAGES:
        return None
    peer_type = payload.get("peer_type")
    if peer_type is not None and (not isinstance(peer_type, str) or not peer_type):
        return None
    return cast(ChannelBackfillRequest, dict(payload))


def _fallback_request(payload: dict[str, object]) -> ChannelBackfillRequest:
    """形状不对时，结果帧仍尽量带回宿主能对上号的 id。"""
    request_id = payload.get("request_id")
    account_id = payload.get("account_id")
    peer_id = payload.get("peer_id")
    return cast(
        ChannelBackfillRequest,
        {
            "request_id": request_id if isinstance(request_id, str) and request_id else BACKFILL_INVALID,
            "account_id": account_id if isinstance(account_id, str) and account_id else BACKFILL_INVALID,
            "peer_id": peer_id if isinstance(peer_id, str) else "",
        },
    )


async def handle(
    payload: dict[str, object],
    *,
    adapter_for: Callable[[str], ProviderAdapter | None],
    emit_event: Callable[[ProviderAdapter], EmitEvent],
    emit_frame: EmitFrame,
) -> ChannelBackfillResult:
    request = parse_request(payload)
    if request is None:
        result = backfill_failed(_fallback_request(payload), BACKFILL_INVALID, retryable=False)
    else:
        adapter = adapter_for(request["account_id"])
        if adapter is None:
            result = backfill_failed(request, ACCOUNT_UNKNOWN, retryable=False)
        else:
            try:
                result = await adapter.backfill(request, emit_event(adapter))
            except Exception:
                result = backfill_failed(request, BACKFILL_CRASHED, retryable=True)
    emit_frame(ConnectorFrameKind.BACKFILL, dict(result))
    return result
