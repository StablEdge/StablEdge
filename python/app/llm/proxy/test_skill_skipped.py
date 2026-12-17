"""企业 Skill 不可用时不阻塞对话：DAB `skill_skipped` 透传与旧版 409 兜底识别。

测试数据只用虚构占位串（fake-skill-uuid 等），不涉及任何真实 Skill 内容。
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from app.api.agent.sse import SSE
from app.api.agent.stream_chunks import _normalize_chunk
from app.llm.proxy.errors import (
    BackendProxyHttpError,
    error_from_event,
    error_from_response,
    structured_error_payload,
)
from app.llm.proxy.skill_skipped import (
    CATEGORY_ENCRYPTION_SKILL,
    CODE_SKILL_VERSION_NOT_EXECUTABLE,
    REASON_VERSION_NOT_EXECUTABLE,
    SKILL_SKIPPED_EVENT,
    SKILL_SKIPPED_KEY,
    SKILLS_SKIPPED_FIELD,
    skipped_kwargs,
)
from app.llm.proxy.stream_events import _STREAM_DONE, _chat_result_from_generate_data, _iter_event_chunks
from app.primitives.messages import AIMessage

SKILL_A = "fake-skill-uuid-a"
SKILL_B = "fake-skill-uuid-b"
VERSION = "fake-version-uuid"
TOOL_USE = "fake-tool-use-1"
REVISION = 7
HTTP_CONFLICT = 409


def _skipped(skill: str = SKILL_A, *, revision: Any = REVISION, tool_use: str = TOOL_USE) -> dict[str, Any]:
    return {
        "skill_uuid": skill,
        "version_uuid": VERSION,
        "tool_use_id": tool_use,
        "code": CODE_SKILL_VERSION_NOT_EXECUTABLE,
        "reason": REASON_VERSION_NOT_EXECUTABLE,
        "availability_revision": revision,
    }


def _run(events: list[dict[str, Any]]) -> list[Any]:
    acc: dict[int, dict] = {}
    out: list[Any] = []
    for event in events:
        out.extend(chunk for chunk, _ in _iter_event_chunks(event, acc))
    return out


def _skipped_frames(chunks: list[Any]) -> list[dict[str, Any]]:
    frames: list[dict[str, Any]] = []
    for chunk in chunks:
        if chunk is _STREAM_DONE:
            continue
        frames.extend(evt for evt in _normalize_chunk(chunk.message) if evt["type"] == SSE.SKILL_SKIPPED)
    return frames


def test_sse_constant_matches_dab_event_name() -> None:
    assert SSE.SKILL_SKIPPED == SKILL_SKIPPED_EVENT


def test_stream_event_is_relayed_as_sse_frame_with_all_fields() -> None:
    frames = _skipped_frames(_run([{"type": SKILL_SKIPPED_EVENT, **_skipped()}]))
    assert frames == [{"type": SSE.SKILL_SKIPPED, **_skipped()}]


def test_null_revision_is_kept_as_none() -> None:
    frames = _skipped_frames(_run([{"type": SKILL_SKIPPED_EVENT, **_skipped(revision=None)}]))
    assert frames[0]["availability_revision"] is None


@pytest.mark.parametrize("bad", [0, -1, "7", True, 1.5])
def test_non_positive_int_revision_is_normalized_to_none(bad: Any) -> None:
    frames = _skipped_frames(_run([{"type": SKILL_SKIPPED_EVENT, **_skipped(revision=bad)}]))
    assert frames[0]["availability_revision"] is None


def test_event_without_skill_uuid_is_dropped_without_breaking_stream() -> None:
    chunks = _run([{"type": SKILL_SKIPPED_EVENT, "skill_uuid": "bad value with spaces"}, {"type": "done"}])
    assert _skipped_frames(chunks) == []
    assert chunks[-1] is _STREAM_DONE


def test_multiple_events_in_one_turn_each_relayed() -> None:
    events = [
        {"type": "ping"},
        {"type": SKILL_SKIPPED_EVENT, **_skipped(SKILL_A, tool_use="fake-tool-use-1")},
        {"type": SKILL_SKIPPED_EVENT, **_skipped(SKILL_A, tool_use="fake-tool-use-2")},
        {"type": SKILL_SKIPPED_EVENT, **_skipped(SKILL_B, tool_use="fake-tool-use-3")},
        {"type": "delta", "delta": "hi"},
        {"type": "done"},
    ]
    frames = _skipped_frames(_run(events))
    assert [f["skill_uuid"] for f in frames] == [SKILL_A, SKILL_A, SKILL_B]


def test_event_right_before_done_is_relayed_before_done_sentinel() -> None:
    chunks = _run([{"type": SKILL_SKIPPED_EVENT, **_skipped()}, {"type": "done"}])
    assert chunks[-1] is _STREAM_DONE
    assert len(_skipped_frames(chunks[:-1])) == 1


def test_event_right_before_error_is_relayed_then_error_raises() -> None:
    acc: dict[int, dict] = {}
    relayed = [c for c, _ in _iter_event_chunks({"type": SKILL_SKIPPED_EVENT, **_skipped()}, acc)]
    assert len(_skipped_frames(relayed)) == 1
    with pytest.raises(RuntimeError):
        list(_iter_event_chunks({"type": "error", "error": "boom", "status": 500, "code": "X"}, acc))


def test_unknown_event_is_ignored() -> None:
    assert _run([{"type": "some_future_event", "skill_uuid": SKILL_A}]) == []


def test_non_stream_field_skills_skipped_is_relayed() -> None:
    data = {
        "choices": [{"message": {"content": "ok"}}],
        SKILLS_SKIPPED_FIELD: [_skipped(), _skipped(SKILL_B, revision=None)],
    }
    msg = _chat_result_from_generate_data(data).generations[0].message
    frames = [e for e in _normalize_chunk(msg) if e["type"] == SSE.SKILL_SKIPPED]
    assert [f["skill_uuid"] for f in frames] == [SKILL_A, SKILL_B]
    assert frames[1]["availability_revision"] is None


def test_non_stream_singular_field_name_is_not_read() -> None:
    data = {"choices": [{"message": {"content": "ok"}}], SKILL_SKIPPED_EVENT: [_skipped()]}
    msg = _chat_result_from_generate_data(data).generations[0].message
    assert SKILL_SKIPPED_KEY not in msg.additional_kwargs


def test_non_stream_field_absent_adds_nothing() -> None:
    msg = _chat_result_from_generate_data({"choices": [{"message": {"content": "ok"}}]}).generations[0].message
    assert SKILL_SKIPPED_KEY not in msg.additional_kwargs
    assert skipped_kwargs(msg) == {}
    assert not [e for e in _normalize_chunk(msg) if e["type"] == SSE.SKILL_SKIPPED]


def test_fallback_kwargs_carry_items_from_non_stream_result() -> None:
    msg = AIMessage(content="", additional_kwargs={SKILL_SKIPPED_KEY: [_skipped()]})
    assert skipped_kwargs(msg) == {SKILL_SKIPPED_KEY: [_skipped()]}


# ── 旧版 DAB 兜底识别：code + category 同时命中 ─────────────────────────


def is_skill_withdrawn_error(exc: BaseException | None) -> bool:
    """测试辅助：前端的识别口径——sidecar 解析出的 code 与 category 同时命中。"""
    if not isinstance(exc, BackendProxyHttpError):
        return False
    return exc.info.code == CODE_SKILL_VERSION_NOT_EXECUTABLE and exc.info.category == CATEGORY_ENCRYPTION_SKILL


def _legacy_body(code: str, category: str) -> dict[str, Any]:
    return {
        "detail": {
            "status": HTTP_CONFLICT,
            "category": category,
            "code": code,
            "detail": "skill version not executable",
            "details": {"anything": ["shape", "varies"]},
            "request_id": "fake-request-id",
            "attempt_id": "fake-attempt-id",
            "provider_dispatched": False,
        }
    }


def _response(body: dict[str, Any]) -> httpx.Response:
    return httpx.Response(HTTP_CONFLICT, content=json.dumps(body).encode("utf-8"))


def _legacy_event(code: str, category: str) -> dict[str, Any]:
    return {
        "type": "error",
        "error": "skill not executable",
        "status": HTTP_CONFLICT,
        "category": category,
        "code": code,
    }


def test_non_stream_409_nested_detail_is_recognized_and_payload_carries_code_category() -> None:
    exc = error_from_response(_response(_legacy_body(CODE_SKILL_VERSION_NOT_EXECUTABLE, CATEGORY_ENCRYPTION_SKILL)))
    assert is_skill_withdrawn_error(exc)
    payload = structured_error_payload(exc)
    assert payload["code"] == CODE_SKILL_VERSION_NOT_EXECUTABLE
    assert payload["category"] == CATEGORY_ENCRYPTION_SKILL


def test_stream_top_level_error_event_is_recognized() -> None:
    with pytest.raises(RuntimeError) as raised:
        _run([_legacy_event(CODE_SKILL_VERSION_NOT_EXECUTABLE, CATEGORY_ENCRYPTION_SKILL)])
    assert is_skill_withdrawn_error(raised.value)
    payload = structured_error_payload(raised.value)
    assert (payload["code"], payload["category"]) == (CODE_SKILL_VERSION_NOT_EXECUTABLE, CATEGORY_ENCRYPTION_SKILL)


@pytest.mark.parametrize(
    ("code", "category"),
    [
        (CODE_SKILL_VERSION_NOT_EXECUTABLE, "dab_prompt_cache_conflict"),
        ("SOME_OTHER_CODE", CATEGORY_ENCRYPTION_SKILL),
    ],
)
def test_mismatched_code_or_category_is_not_recognized(code: str, category: str) -> None:
    assert not is_skill_withdrawn_error(error_from_response(_response(_legacy_body(code, category))))
    assert not is_skill_withdrawn_error(error_from_event(_legacy_event(code, category)))


def test_unlisted_upstream_category_is_not_passed_through() -> None:
    exc = error_from_event(_legacy_event("SOME_OTHER_CODE", "made_up_category"))
    assert exc.info.category != "made_up_category"  # type: ignore[union-attr]


def test_plain_runtime_error_is_not_recognized() -> None:
    assert not is_skill_withdrawn_error(RuntimeError(CODE_SKILL_VERSION_NOT_EXECUTABLE))
