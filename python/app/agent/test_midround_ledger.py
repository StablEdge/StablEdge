"""轮中送达补写账本：按 delivery_id 幂等、TTL / 每条流上限、收尾字段为空不带、外发失败仍记账。"""

from __future__ import annotations

from collections.abc import Iterator
from unittest.mock import patch

import pytest

from app.agent import midround_ledger
from app.agent.eventbus.testing import failing_bus
from app.agent.generated_midround_delivery import MidRoundDelivery
from app.agent.nodes import midround_delivery
from app.runtime.context import current_stream_id, current_thread_id

THREAD = "thread-ledger"
STREAM = "stream-ledger"


@pytest.fixture(autouse=True)
def _clean() -> Iterator[None]:
    midround_ledger.reset_for_tests()
    yield
    midround_ledger.reset_for_tests()


def _delivery(content: str = "结论") -> MidRoundDelivery:
    return midround_delivery.build_delivery(content, f"<m>{content}", [{"worker_id": "w1"}])


def test_record_is_idempotent_by_delivery_id() -> None:
    first, second = _delivery("一"), _delivery("二")
    midround_ledger.record(THREAD, STREAM, first)
    midround_ledger.record(THREAD, STREAM, dict(first))  # type: ignore[arg-type]
    midround_ledger.record(THREAD, STREAM, second)
    ids = [item["delivery_id"] for item in midround_ledger.deliveries(THREAD, STREAM)]
    assert ids == [first["delivery_id"], second["delivery_id"]]


def test_streams_are_separate_and_stream_id_falls_back_to_thread() -> None:
    midround_ledger.record(THREAD, None, _delivery())
    assert midround_ledger.deliveries(THREAD, STREAM) == []
    assert len(midround_ledger.deliveries(THREAD, THREAD)) == 1
    assert len(midround_ledger.deliveries(THREAD, None)) == 1


def test_record_without_thread_or_delivery_id_is_ignored() -> None:
    midround_ledger.record("", STREAM, _delivery())
    broken = dict(_delivery())
    broken["delivery_id"] = ""
    midround_ledger.record(THREAD, STREAM, broken)  # type: ignore[arg-type]
    assert midround_ledger.deliveries(THREAD, STREAM) == []
    assert midround_ledger.deliveries("", STREAM) == []


def test_entries_expire_after_ttl() -> None:
    with patch.object(midround_ledger.time, "monotonic", return_value=1000.0):
        midround_ledger.record(THREAD, STREAM, _delivery())
    later = 1000.0 + midround_ledger.MIDROUND_LEDGER_TTL_SECONDS + 1
    with patch.object(midround_ledger.time, "monotonic", return_value=later):
        assert midround_ledger.deliveries(THREAD, STREAM) == []


def test_per_stream_cap_keeps_the_latest() -> None:
    items = [_delivery(str(index)) for index in range(midround_ledger.MIDROUND_LEDGER_MAX_PER_STREAM + 3)]
    for item in items:
        midround_ledger.record(THREAD, STREAM, item)
    kept = midround_ledger.deliveries(THREAD, STREAM)
    assert len(kept) == midround_ledger.MIDROUND_LEDGER_MAX_PER_STREAM
    assert kept[-1]["delivery_id"] == items[-1]["delivery_id"]
    assert kept[0]["delivery_id"] == items[3]["delivery_id"]


def test_stream_cap_evicts_the_oldest_stream() -> None:
    for index in range(midround_ledger.MIDROUND_LEDGER_MAX_STREAMS + 1):
        midround_ledger.record(THREAD, f"s{index}", _delivery())
    assert midround_ledger.deliveries(THREAD, "s0") == []
    assert len(midround_ledger.deliveries(THREAD, f"s{midround_ledger.MIDROUND_LEDGER_MAX_STREAMS}")) == 1


def test_ledger_always_has_the_list_and_terminal_fields_only_when_non_empty() -> None:
    assert midround_ledger.LEDGER_FIELD == "midround_deliveries"
    assert midround_ledger.ledger(THREAD, STREAM) == {"midround_deliveries": []}
    assert midround_ledger.terminal_fields(THREAD, STREAM) == {}
    delivery = _delivery()
    midround_ledger.record(THREAD, STREAM, delivery)
    fields = midround_ledger.terminal_fields(THREAD, STREAM)
    assert fields == {"midround_deliveries": [dict(delivery)]}


@pytest.mark.asyncio
async def test_announce_records_even_if_the_frame_cannot_be_sent() -> None:
    """帧发不出去（断流）时仍在账本里：收尾帧 / 宿主查询把它交还前端补写。"""

    tokens = (current_thread_id.set(THREAD), current_stream_id.set(STREAM))
    try:
        delivery = _delivery()
        with failing_bus():
            await midround_delivery.announce(delivery, None)
            await midround_delivery.announce(delivery, None)
    finally:
        current_stream_id.reset(tokens[1])
        current_thread_id.reset(tokens[0])
    assert [item["delivery_id"] for item in midround_ledger.deliveries(THREAD, STREAM)] == [delivery["delivery_id"]]
