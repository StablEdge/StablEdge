"""轮中送达的外发：后台子代理结论 / 提问在本轮还没结束时注入上下文，同时外发一帧给前端落段。

帧的结构来自协议真相源 ``protocol/agent-v1/midround-delivery.schema.json``（codegen 生成
``app.agent.generated_midround_delivery``）。前端收到帧后把 ``content`` 写成一条系统轮用户段
（``metadata.systemOrigin`` + ``metadata.midRoundDelivery``），后续回答换新 turn，落库顺序与模型
看到的一致：工具结果 → 送达 → 回答；``model_content`` 是模型实际看到的全文，供下一轮重建历史。

本轮已被用户中止时不在轮中送达：结论留在待送达里，由轮末唤醒轮送出，避免同一份结论在
中止的轮里注入了却没人接着用。帧没发出去不影响注入，也不会重发（结论已标记送达）；外发前先记进
补写账本（``app.agent.midround_ledger``），收尾帧与宿主断流查询据此交还前端补写，按 delivery_id 幂等。
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Mapping
from typing import Any

from app.agent import midround_ledger
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_MIDROUND_DELIVERY_APPLIED
from app.agent.generated_midround_delivery import (
    SCHEMA_VERSION,
    MidRoundDelivery,
    MidRoundDeliveryEvent,
    MidRoundDeliveryOrigin,
)
from app.api.agent import cancel_state
from app.primitives.config import RunnableConfig
from app.runtime.context import current_stream_id, current_thread_id

# 帧类型由 SSE 层按事件名补上（sse_frame 把 type 放在最前），自定义事件载荷里不重复携带。
_FRAME_TYPE_KEY = "type"
_WORKER_ID_KEY = "worker_id"


def stream_stopping(thread_id: str) -> bool:
    """本条流是否已被用户中止（取消键与 ``cancel_state`` 同口径：没有 stream_id 时退回 thread_id）。"""
    event = cancel_state._stream_cancel_events.get(current_stream_id.get() or thread_id)
    return event is not None and event.is_set()


def build_delivery(content: str, model_content: str, items: Iterable[Mapping[str, Any]]) -> MidRoundDelivery:
    """一次轮中送达的帧：``content`` 是界面展示原文，``model_content`` 是注入给模型的全文。"""
    worker_ids = [str(item[_WORKER_ID_KEY]) for item in items if item.get(_WORKER_ID_KEY)]
    return MidRoundDelivery(
        schema_version=SCHEMA_VERSION,
        type=MidRoundDeliveryEvent.MIDROUND_DELIVERY_APPLIED,
        delivery_id=uuid.uuid4().hex,
        system_origin=MidRoundDeliveryOrigin.SUBAGENT_RESULTS,
        content=content,
        model_content=model_content,
        worker_ids=worker_ids,
    )


def build_peer_delivery(
    claim_id: str, content: str, model_content: str, peer_messages: Iterable[Mapping[str, Any]]
) -> MidRoundDelivery:
    """peer 插话的帧：``delivery_id`` 用 Host 的认领 id，Host 转发时据此结算这批信已送达。"""
    return MidRoundDelivery(
        schema_version=SCHEMA_VERSION,
        type=MidRoundDeliveryEvent.MIDROUND_DELIVERY_APPLIED,
        delivery_id=claim_id,
        system_origin=MidRoundDeliveryOrigin.PEER_MESSAGE,
        content=content,
        model_content=model_content,
        worker_ids=[],
        peer_messages=[dict(view) for view in peer_messages],  # type: ignore[typeddict-item]
    )


def event_payload(delivery: MidRoundDelivery) -> dict[str, Any]:
    """自定义事件载荷：去掉帧类型，其余字段原样外发。"""
    return {key: value for key, value in delivery.items() if key != _FRAME_TYPE_KEY}


async def announce(delivery: MidRoundDelivery, config: RunnableConfig | None) -> None:
    """外发轮中送达帧；失败只记日志、不重试（结论已注入且已标记送达，重发会让前端落两条段）。

    外发前先记账：帧丢了、流断了，收尾帧 / 宿主查询仍能把这条交还前端补写。
    """
    midround_ledger.record(current_thread_id.get() or "", current_stream_id.get(), delivery)
    await dispatch(CUSTOM_EVENT_MIDROUND_DELIVERY_APPLIED, event_payload(delivery))
