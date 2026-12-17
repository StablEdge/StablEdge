"""``_maybe_compact`` 与后台压缩阶段的衔接：阶段出错隔离、换入后同步失败仍发 applied、换入清零熔断计数。"""

from __future__ import annotations

import asyncio

import pytest

from app.agent.context.background_compact_constants import COMPACT_PAYLOAD_COMPACTION_ID
from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX, CompactResult
from app.agent.nodes import agent_node_support as support_module
from app.agent.nodes.agent_node_background_compact import BackgroundStage
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage

APPLIED = {COMPACT_PAYLOAD_COMPACTION_ID: "compaction-1"}
PRIOR_FAILURES = 2


class _Engine:
    async def get_model_profile(self, _model_id):
        return {"context_window": 200_000}


def _history() -> list:
    return [
        HumanMessage(content="修登录 bug", id="seg:1"),
        AIMessage(content="", id="lc_run--1", tool_calls=[{"name": "grep", "args": {}, "id": "call-1"}]),
        ToolMessage(content="result", tool_call_id="call-1"),
    ]


def _spliced() -> list:
    return [
        HumanMessage(content=SUMMARY_HANDOFF_PREFIX + "s"),
        *_history()[1:],
    ]


def _stage_returning(stage: BackgroundStage):
    async def _stage(*_args, **_kwargs):
        return stage

    return _stage


def _sync(result: CompactResult, calls: list):
    async def _compact(messages, *_args, **_kwargs):
        calls.append(messages)
        return result

    return _compact


def _state() -> dict:
    return {"compact_failure_count": PRIOR_FAILURES, "surface": "local", "model_config": {"agent": "test-model"}}


@pytest.mark.asyncio
async def test_stage_error_falls_back_to_sync_compaction(monkeypatch) -> None:
    """S2：后台阶段抛错不打断主对话，告警带堆栈并退回同步压缩。"""

    async def _broken(*_args, **_kwargs):
        raise RuntimeError("registry bug")

    calls: list = []
    ok = CompactResult(
        summary_msg=HumanMessage(content=SUMMARY_HANDOFF_PREFIX + "s"),
        summary_text="s",
    )
    monkeypatch.setattr(support_module, "background_compact_stage", _broken)
    monkeypatch.setattr(support_module, "should_autocompact", lambda *_a, **_k: True)
    monkeypatch.setattr(support_module, "compact_conversation", _sync(ok, calls))
    messages, compacted, succeeded, failures, _, payload = await support_module._maybe_compact(
        _history(), _state(), _Engine(), None
    )
    assert calls == [_history()]
    assert compacted and succeeded and failures == 0
    assert messages[0].content.startswith(SUMMARY_HANDOFF_PREFIX) and payload is not None


@pytest.mark.asyncio
async def test_stage_cancellation_is_not_swallowed(monkeypatch) -> None:
    async def _cancelled(*_args, **_kwargs):
        raise asyncio.CancelledError

    monkeypatch.setattr(support_module, "background_compact_stage", _cancelled)
    with pytest.raises(asyncio.CancelledError):
        await support_module._maybe_compact(_history(), _state(), _Engine(), None)


@pytest.mark.asyncio
async def test_handled_splice_resets_the_failure_count(monkeypatch) -> None:
    stage = BackgroundStage(messages=_spliced(), spliced=True, handled=True, payload=APPLIED)
    monkeypatch.setattr(support_module, "background_compact_stage", _stage_returning(stage))
    _, compacted, succeeded, failures, _, payload = await support_module._maybe_compact(
        _history(), _state(), _Engine(), None
    )
    assert compacted and succeeded and failures == 0 and payload == APPLIED


@pytest.mark.asyncio
async def test_unhandled_splice_runs_sync_compaction_with_whole_context_tokens(monkeypatch) -> None:
    """换入后整段仍在硬线之上：只算消息的触发判断看不到 system 与工具，不能据它跳过同步压缩。"""
    spliced_tokens = 190_000
    stage = BackgroundStage(messages=_spliced(), spliced=True, handled=False, payload=APPLIED, tokens=spliced_tokens)
    seen: dict = {}
    ok = CompactResult(summary_msg=HumanMessage(content=SUMMARY_HANDOFF_PREFIX + "s2"), summary_text="s2")

    async def _compact(messages, *_args, **kwargs):
        seen.update(kwargs, messages=messages)
        return ok

    monkeypatch.setattr(support_module, "background_compact_stage", _stage_returning(stage))
    monkeypatch.setattr(support_module, "should_autocompact", lambda *_a, **_k: False)
    monkeypatch.setattr(support_module, "compact_conversation", _compact)
    messages, compacted, succeeded, failures, _, payload = await support_module._maybe_compact(
        _history(), _state(), _Engine(), None
    )
    assert seen["messages"] == _spliced()
    assert seen["context_tokens_before"] == spliced_tokens
    assert compacted and succeeded and failures == 0
    assert messages[0].content.endswith("s2") and payload is not None and payload != APPLIED


@pytest.mark.asyncio
async def test_sync_failure_after_splice_still_reports_applied(monkeypatch) -> None:
    """换入后仍在硬线之上、同步压缩又失败：仍发换入的 compact_applied，两端历史不分叉。"""
    stage = BackgroundStage(messages=_spliced(), spliced=True, handled=False, payload=APPLIED)
    calls: list = []
    failed = CompactResult(failed=True, failure_reason="boom", conservative_messages=_spliced())
    monkeypatch.setattr(support_module, "background_compact_stage", _stage_returning(stage))
    monkeypatch.setattr(support_module, "should_autocompact", lambda *_a, **_k: True)
    monkeypatch.setattr(support_module, "compact_conversation", _sync(failed, calls))
    messages, compacted, succeeded, failures, _, payload = await support_module._maybe_compact(
        _history(), _state(), _Engine(), None
    )
    assert calls == [_spliced()]
    assert compacted and succeeded and payload == APPLIED
    assert messages == _spliced()
    # 换入算一次成功，同步失败从零起算。
    assert failures == 1
