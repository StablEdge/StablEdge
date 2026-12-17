"""会话级记忆进每轮 head：只发变化，压缩（历史裁剪）后原样补发，system 快照段与工具列表不受影响。"""

from __future__ import annotations

import json
from dataclasses import astuple

import pytest

from app.agent.nodes.definition_reissue import reissue_head_after_compact
from app.agent.prompts import build_system_snapshot
from app.agent.prompts.definition import HEAD_VALUES_STATE_KEY, SEEN_STATE_KEY
from app.agent.prompts.definition_keys import HEAD_THREAD_MEMORY
from app.api.agent.contracts import HistoryItem
from app.api.agent.contracts import MessageRequest as _MessageRequest
from app.api.agent.invocation import prepare_invocation
from app.primitives.function_calling import convert_to_tool_schema
from app.tools.memory_tools import LongTermMemory, memory

BLOCK = "本对话记忆（1/30 条，13/2000 字）\n- [tm-0123456789ab r1] 合并只允许 domode→internal"
NEXT = BLOCK + "\n- [tm-ffffffffffff r1] 禁止 git stash"
KEY_LINE = f"\n{HEAD_THREAD_MEMORY}:\n"


class MessageRequest(_MessageRequest):
    model_key: str = "test-model"


@pytest.fixture
def thread_memory(monkeypatch) -> list[str | None]:
    """每次 prepare_invocation 取下一个会话级记忆取值；长期记忆两种视图恒定。"""
    values: list[str | None] = []

    class FakeSecurityProxy:
        def __init__(self, _base_url: str):
            pass

        async def read_cache_boundary(self, _thread_id: str):
            return {}

        async def read_context_cycle(self, _thread_id: str):
            return None

    async def fake_memory(_thread_id: str) -> LongTermMemory:
        return LongTermMemory(full="## 全局 · 深刻记忆\n- 长期", deep="长期", thread=values.pop(0))

    async def fake_scope(previous: str):
        return {"scope": "full"}, previous or "sha256:scope", False

    async def fake_instructions(_thread_id: str, **_kwargs):
        return {"content": "", "fingerprint": "", "source_path": "", "source_kind": "", "byte_count": 0}

    async def no_images(*_args, **_kwargs):
        return [], ""

    async def no_vision(*_args, **_kwargs):
        return False, {}

    monkeypatch.setattr("app.api.agent.invocation._resolve_image_support", no_images)
    monkeypatch.setattr("app.api.agent.invocation.resolve_model_vision_support", no_vision)
    monkeypatch.setattr("app.api.agent.invocation.load_long_term_memory", fake_memory)
    monkeypatch.setattr("app.api.agent.invocation.create_scope_snapshot", fake_scope)
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", FakeSecurityProxy)
    monkeypatch.setattr("app.api.agent.invocation.load_project_instructions", fake_instructions)
    return values


async def _ask(history: list[HistoryItem]):
    return await prepare_invocation(MessageRequest(thread_id="thread-tm", content="继续", history=history))


def _sent(invocation) -> list[HistoryItem]:
    return [
        HistoryItem(
            type="human",
            role="user",
            content=invocation.effective_content,
            definition_state=invocation.definition_state,
        ),
        HistoryItem(type="ai", role="assistant", content="好"),
    ]


def _tool_schema() -> str:
    return json.dumps(convert_to_tool_schema(memory), ensure_ascii=False, sort_keys=True)


@pytest.mark.asyncio
async def test_thread_memory_is_sent_on_change_and_verbatim_after_compaction(thread_memory) -> None:
    thread_memory.extend([BLOCK, BLOCK, NEXT, NEXT, None])
    schema_before = _tool_schema()

    first = await _ask([])
    assert KEY_LINE in first.effective_content
    assert "- [tm-0123456789ab r1] 合并只允许 domode→internal" in first.effective_content

    unchanged = await _ask(_sent(first))
    assert HEAD_THREAD_MEMORY not in unchanged.effective_content

    # 写入后：head 发新值；system 快照段与工具列表逐字节不变。
    written = await _ask(_sent(first))
    assert "- [tm-ffffffffffff r1] 禁止 git stash" in written.effective_content
    assert astuple(build_system_snapshot(written.initial_state, root_instructions=True)) == astuple(
        build_system_snapshot(first.initial_state, root_instructions=True)
    )
    assert written.initial_state["long_term_memory"] == first.initial_state["long_term_memory"]
    assert _tool_schema() == schema_before

    # 压缩把带 head 的消息换成摘要：同一取值原样重发。
    compacted = await _ask([HistoryItem(type="human", role="user", content="摘要"), _sent(written)[1]])
    assert KEY_LINE in compacted.effective_content
    for line in NEXT.splitlines()[1:]:
        assert line in compacted.effective_content

    # 读失败（None）：本轮不出值，不把模型看到的清空。
    failed = await _ask(_sent(written))
    assert HEAD_THREAD_MEMORY not in failed.effective_content


@pytest.mark.asyncio
async def test_absent_thread_memory_is_not_sent(thread_memory) -> None:
    thread_memory.append(None)
    invocation = await _ask([])
    assert HEAD_THREAD_MEMORY not in invocation.effective_content


@pytest.mark.asyncio
async def test_mid_turn_compaction_reissues_the_latest_entries(monkeypatch) -> None:
    async def latest(thread_id: str, _proxy=None) -> str:
        assert thread_id == "thread-tm"
        return NEXT

    monkeypatch.setattr("app.tools.thread_memory.load_thread_memory", latest)
    state = {SEEN_STATE_KEY: {}, HEAD_VALUES_STATE_KEY: {HEAD_THREAD_MEMORY: BLOCK}, "context_cycle": None}

    messages, update, record = await reissue_head_after_compact(state, [], thread_id="thread-tm")

    assert record is not None and "禁止 git stash" in record.text
    assert HEAD_THREAD_MEMORY in update[SEEN_STATE_KEY]
    # 轮初没出过值（团队、子代理）时不去宿主读。
    _, again, _ = await reissue_head_after_compact({**state, HEAD_VALUES_STATE_KEY: {}}, [], thread_id="thread-tm")
    assert HEAD_THREAD_MEMORY not in again[SEEN_STATE_KEY]
