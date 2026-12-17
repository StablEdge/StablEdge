"""周期内的续跑 head（M1）与离开工作树补句（M5）只进用户侧消息：system 快照与 cache_epoch 不动。"""

from __future__ import annotations

import pytest

from app.agent.context.context_cycle import MODE_PROFILE_KEY, cycle_anchor, mode_profile, start_cycle
from app.agent.prompts.scope_hint import LEFT_WORKTREE_SENTENCE, WORKTREE_SENTENCE_LEAD
from app.api.agent.contracts import HistoryItem
from app.api.agent.invocation import prepare_invocation
from app.api.agent.test_invocation_cache_boundary import (  # noqa: F401  autouse fixture 随导入注册
    MessageRequest,
    _isolate_prepare_invocation,
)
from app.primitives.messages import HumanMessage, SystemMessage

EPOCH = 5
SCOPE = "工作区 D:/w"
SNAPSHOT = "周期快照"
_PROFILE = mode_profile({"chat_mode": "agent", "mode_signature": "agent:lite"})
#: 周期起点的第一条用户消息；两组请求都以它开头，沿用同一周期。
FIRST = "摘要"
_CYCLE = start_cycle(anchor=cycle_anchor(FIRST), snapshot=SNAPSHOT, baseline={MODE_PROFILE_KEY: _PROFILE}).to_payload()


@pytest.fixture(autouse=True)
def _in_cycle(monkeypatch, _isolate_prepare_invocation):  # noqa: F811  在通用替身之后覆盖 Host 代理
    class CycleProxy:
        def __init__(self, _base_url: str):
            pass

        async def read_cache_boundary(self, _thread_id: str):
            return {"cache_epoch": EPOCH, "mode_signature": "agent:lite"}

        async def read_context_cycle(self, _thread_id: str):
            return dict(_CYCLE)

    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", CycleProxy)
    monkeypatch.setattr("app.api.agent.definition_message.scope_value", lambda _info: SCOPE)


def _request(history: list[HistoryItem], **overrides) -> MessageRequest:
    return MessageRequest(
        thread_id="thread-cycle-stability",
        content=overrides.pop("content", "继续"),
        chat_mode="agent",
        mode_signature="agent:lite",
        cache_epoch=EPOCH,
        previous_structure_fingerprint="sha256:structure",
        history=history,
        **overrides,
    )


def _assert_cycle_untouched(invocation) -> None:
    state = invocation.initial_state
    assert state["cache_epoch"] == EPOCH
    assert state["cache_boundary_reasons"] == []
    assert state["context_cycle"]["cycle_id"] == _CYCLE["cycle_id"]
    assert state["context_cycle"]["snapshot"] == SNAPSHOT
    # system 由 agent 节点按周期快照生成：这里不能出现任何 SystemMessage。
    assert not any(isinstance(message, SystemMessage) for message in state["messages"])


@pytest.mark.asyncio
async def test_compact_resume_head_stays_out_of_system_and_epoch() -> None:
    summary = [HistoryItem(type="human", role="user", content=FIRST)]
    plain = await prepare_invocation(_request(summary))
    resumed = await prepare_invocation(_request(summary, content="", resume=True))

    _assert_cycle_untouched(plain)
    _assert_cycle_untouched(resumed)
    assert resumed.initial_state["scope_fingerprint"] == plain.initial_state["scope_fingerprint"]
    last = resumed.initial_state["messages"][-1]
    assert isinstance(last, HumanMessage) and f"\nscope: {SCOPE}\n" in str(last.content)


@pytest.mark.asyncio
async def test_left_worktree_sentence_stays_out_of_system_and_epoch() -> None:
    first = HistoryItem(type="human", role="user", content=FIRST)
    reply = HistoryItem(type="ai", role="assistant", content="好")
    plain = await prepare_invocation(_request([first, reply]))
    worktree_turn = HistoryItem(
        type="human", role="user", content=f"&lt;definition-head>\nscope: {SCOPE}{WORKTREE_SENTENCE_LEAD}\n"
    )
    left = await prepare_invocation(_request([first, reply, worktree_turn, reply]))

    _assert_cycle_untouched(plain)
    _assert_cycle_untouched(left)
    assert left.initial_state["scope_fingerprint"] == plain.initial_state["scope_fingerprint"]
    assert LEFT_WORKTREE_SENTENCE in left.effective_content
    assert LEFT_WORKTREE_SENTENCE not in plain.effective_content
