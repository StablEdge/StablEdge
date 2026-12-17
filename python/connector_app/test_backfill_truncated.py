"""补拉结果帧的 ``truncated``：翻满 max_pages 且平台仍 has_more 时为 true，其余情况不带。

另外锁住协议：``truncated`` 是顶层可选 boolean（不在 required 里），带与不带都合 schema，
旧帧（不带）照样是合法结果帧。
"""

import json
from pathlib import Path
from typing import cast

import pytest

from connector_app.generated_backfill_result import ChannelBackfillResult, ChannelBackfillStatus
from connector_app.test_lark_history import SINCE_MS, adapter, history_queries, item, page, request, run
from connector_app.transport import TransportResponse

SCHEMA = Path(__file__).resolve().parents[2] / "protocol" / "channel-v1" / "backfill-result.schema.json"
JSON_TYPES: dict[str, type | tuple[type, ...]] = {"string": str, "integer": int, "boolean": bool}


def conforms(frame: dict[str, object]) -> None:
    """不依赖 jsonschema 的最小校验：必填齐、无多余键、标量类型对（bool 不冒充 integer）。"""
    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    properties: dict[str, dict[str, object]] = schema["properties"]
    assert set(schema["required"]) <= set(frame)
    assert set(frame) <= set(properties)
    for key, value in frame.items():
        expected = JSON_TYPES[cast(str, properties[key]["type"])]
        assert isinstance(value, expected), key
        if properties[key]["type"] == "integer":
            assert not isinstance(value, bool), key


def endless(count: int) -> list[TransportResponse]:
    return [page([item(f"om-{n}", SINCE_MS + n)], token=f"tok-{n + 1}") for n in range(count)]


def test_full_pages_that_still_have_more_are_marked_truncated() -> None:
    lark, transport = adapter(endless(3))
    result, emitted = run(lark, request(max_pages=2))
    assert len(history_queries(transport)) == 2
    assert result["status"] == ChannelBackfillStatus.COMPLETED
    assert result["truncated"] is True
    assert result["fetched_count"] == len(emitted) == 2
    assert result["max_create_time_ms"] == SINCE_MS + 1
    conforms(result)


def test_the_protocol_page_cap_also_marks_truncated() -> None:
    lark, transport = adapter(endless(12))
    result, _ = run(lark, request(max_pages=99))
    assert len(history_queries(transport)) == 10
    assert result["truncated"] is True


@pytest.mark.parametrize(
    ("responses", "max_pages"),
    [
        pytest.param([page([item("om-1", SINCE_MS + 1)])], 3, id="one-page-no-more"),
        pytest.param(
            [page([item("om-1", SINCE_MS + 1)], token="tok-2"), page([item("om-2", SINCE_MS + 2)])],
            2,
            id="last-allowed-page-has-no-more",
        ),
        pytest.param([page([])], 1, id="empty"),
    ],
)
def test_a_history_that_ran_out_is_not_truncated(responses: list[TransportResponse], max_pages: int) -> None:
    lark, _ = adapter(responses)
    result, _ = run(lark, request(max_pages=max_pages))
    assert result["status"] == ChannelBackfillStatus.COMPLETED
    assert "truncated" not in result
    conforms(result)


def test_has_more_without_a_next_token_is_not_truncated() -> None:
    no_token = TransportResponse(200, {"code": 0, "data": {"items": [item("om-1", SINCE_MS + 1)], "has_more": True}})
    lark, _ = adapter([no_token])
    result, _ = run(lark, request(max_pages=1))
    assert "truncated" not in result


def test_a_failure_is_never_truncated() -> None:
    lark, _ = adapter([page([item("om-1", SINCE_MS + 1)], token="tok-2"), TransportResponse(502, {})])
    result, _ = run(lark, request(max_pages=2))
    assert result["status"] == ChannelBackfillStatus.FAILED
    assert "truncated" not in result
    conforms(result)


def test_truncated_is_an_optional_top_level_boolean() -> None:
    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    assert schema["properties"]["truncated"]["type"] == "boolean"
    assert "truncated" not in schema["required"]
    assert "truncated" in ChannelBackfillResult.__optional_keys__
    assert ChannelBackfillResult.__annotations__["truncated"].__args__ == (bool,)


def test_old_frames_without_truncated_still_conform() -> None:
    old: dict[str, object] = {
        "schema_version": 1,
        "request_id": "bf-1",
        "account_id": "cli_app",
        "peer_id": "oc-1",
        "status": "completed",
        "fetched_count": 0,
        "retryable": False,
        "completed_at": 1,
    }
    conforms(old)
    conforms({**old, "truncated": True})
    with pytest.raises(AssertionError):
        conforms({**old, "truncated": "yes"})
