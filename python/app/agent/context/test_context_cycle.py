from __future__ import annotations

from typing import Any

import httpx
import pytest

from app.agent.context.cache_metadata import fingerprint
from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX
from app.agent.context.context_cycle import (
    MODE_PROFILE_KEY,
    ContextCycle,
    cycle_anchor,
    cycle_mode_profile,
    frozen_mode_state,
    message_anchor,
    mode_profile,
    needs_new_cycle,
    resolve_context_cycle,
    start_cycle,
)
from app.agent.prompts.remote_surface import REMOTE_SURFACE_CONTEXT
from app.primitives.messages import AIMessage, HumanMessage, SystemMessage
from app.security_proxy import RustSecurityProxy


def test_anchor_is_the_summary_message_fingerprint() -> None:
    summary = SUMMARY_HANDOFF_PREFIX + "已完成：A"
    assert cycle_anchor(summary) == fingerprint(summary)
    assert cycle_anchor("普通的第一条消息") == ""
    assert cycle_anchor(None) == ""


def test_new_cycle_when_missing_or_anchor_moved() -> None:
    stored = start_cycle(anchor="", snapshot="s", baseline={"plugins": "sha256:p"})
    assert needs_new_cycle(None, "")
    assert not needs_new_cycle(stored, "")
    assert needs_new_cycle(stored, cycle_anchor(SUMMARY_HANDOFF_PREFIX + "x"))
    assert len(stored.cycle_id) == 32
    assert stored.started_at_ms > 0


def test_payload_round_trip_and_rejects_malformed() -> None:
    cycle = ContextCycle(cycle_id="c1", anchor="", snapshot="s", baseline={"k": "v"}, started_at_ms=3)
    assert ContextCycle.from_payload(cycle.to_payload()) == cycle
    assert ContextCycle.from_payload(None) is None
    assert ContextCycle.from_payload({"cycle_id": "", "snapshot": "s"}) is None
    assert ContextCycle.from_payload({"cycle_id": "c1"}) is None


@pytest.mark.asyncio
async def test_proxy_reads_and_commits_cycles(monkeypatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    responses = iter([{"cycle": None}, {"cycle": {"cycle_id": "c1", "snapshot": "s"}}, {"committed": True}])

    async def fake_post(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        calls.append((route, payload))
        return next(responses)

    monkeypatch.setattr(RustSecurityProxy, "_post_json", fake_post)
    proxy = RustSecurityProxy("http://host")

    assert await proxy.read_context_cycle("t1") is None
    assert await proxy.read_context_cycle("t1") == {"cycle_id": "c1", "snapshot": "s"}
    cycle = ContextCycle(cycle_id="c2", anchor="", snapshot="s2")
    assert await proxy.commit_context_cycle(thread_id="t1", expected_cycle_id="c1", cycle=cycle.to_payload()) == {
        "committed": True
    }
    assert calls[0] == ("/secure/context-cycle/read", {"thread_id": "t1"})
    assert calls[2] == (
        "/secure/context-cycle/commit",
        {"thread_id": "t1", "expected_cycle_id": "c1", "cycle": cycle.to_payload()},
    )


def test_message_anchor_skips_system_and_remote_surface() -> None:
    summary = SUMMARY_HANDOFF_PREFIX + "已完成：A"
    compacted = [SystemMessage(content="[COMPACT_BOUNDARY]"), HumanMessage(content=summary)]
    remote = [HumanMessage(content=REMOTE_SURFACE_CONTEXT), HumanMessage(content=summary), AIMessage(content="ok")]
    assert message_anchor(compacted) == fingerprint(summary)
    assert message_anchor(remote) == fingerprint(summary)
    assert message_anchor([HumanMessage(content="你好")]) == ""
    assert message_anchor([]) == ""


class _FakeHost:
    def __init__(self, stored: dict[str, Any] | None = None, *, commit_error: Exception | None = None) -> None:
        self.stored = stored
        self.commit_error = commit_error
        self.reads = 0
        self.commits: list[tuple[str, dict[str, Any]]] = []

    async def read(self, thread_id: str) -> dict[str, Any] | None:
        self.reads += 1
        return self.stored

    async def commit(self, *, thread_id: str, expected_cycle_id: str, cycle: dict[str, Any]) -> dict:
        self.commits.append((expected_cycle_id, cycle))
        if self.commit_error is not None:
            raise self.commit_error
        self.stored = cycle
        return {"committed": True, "cycle_id": cycle["cycle_id"]}


@pytest.fixture
def host(monkeypatch) -> _FakeHost:
    fake = _FakeHost()
    monkeypatch.setattr(RustSecurityProxy, "read_context_cycle", fake.read)
    monkeypatch.setattr(RustSecurityProxy, "commit_context_cycle", fake.commit)
    return fake


def _snapshot_builder(calls: list[int]):
    def build() -> tuple[str, dict[str, Any]]:
        calls.append(1)
        return f"snapshot-{len(calls)}", {"instructions": "sha256:i"}

    return build


_PROFILE = mode_profile({"chat_mode": "agent", "mode_signature": "agent:lite"})


async def _resolve(messages, *, current=None, builds: list[int], profile=_PROFILE):
    return await resolve_context_cycle(
        thread_id="t1",
        messages=messages,
        current=current,
        build_snapshot=_snapshot_builder(builds),
        profile=profile,
    )


@pytest.mark.asyncio
async def test_resolve_starts_commits_then_reuses_the_cycle(host: _FakeHost) -> None:
    builds: list[int] = []
    first = await _resolve([HumanMessage(content="你好")], builds=builds)
    assert first is not None and first.snapshot == "snapshot-1"
    assert host.commits == [("", first.to_payload())]

    # 下一轮（state 里还没有周期）从 Host 读回同一周期，不再生成快照。
    again = await _resolve(
        [HumanMessage(content="你好"), AIMessage(content="嗯"), HumanMessage(content="再说")], builds=builds
    )
    assert again == first
    assert builds == [1]

    # 轮内第二次调用直接用 state 里的周期，不再读 Host。
    reads = host.reads
    assert await _resolve([HumanMessage(content="你好")], current=first.to_payload(), builds=builds) == first
    assert host.reads == reads


@pytest.mark.asyncio
async def test_resolve_opens_a_new_cycle_after_compaction(host: _FakeHost) -> None:
    builds: list[int] = []
    first = await _resolve([HumanMessage(content="你好")], builds=builds)
    summary = SUMMARY_HANDOFF_PREFIX + "已完成：A"
    second = await _resolve([HumanMessage(content=summary)], current=first.to_payload(), builds=builds)
    assert second is not None and second.cycle_id != first.cycle_id
    assert second.anchor == fingerprint(summary)
    assert second.snapshot == "snapshot-2"
    assert host.commits[-1] == (first.cycle_id, second.to_payload())


@pytest.mark.asyncio
async def test_resolve_adopts_the_winner_on_conflict(host: _FakeHost, monkeypatch) -> None:
    winner = start_cycle(anchor="", snapshot="winner", baseline={MODE_PROFILE_KEY: _PROFILE})
    request = httpx.Request("POST", "http://host/secure/context-cycle/commit")
    host.commit_error = httpx.HTTPStatusError(
        "conflict", request=request, response=httpx.Response(409, request=request)
    )

    async def read_after_conflict(_proxy, thread_id: str):
        return None if not host.commits else winner.to_payload()

    monkeypatch.setattr(RustSecurityProxy, "read_context_cycle", read_after_conflict)
    resolved = await _resolve([HumanMessage(content="你好")], builds=[])
    assert resolved == winner


@pytest.mark.asyncio
async def test_resolve_keeps_working_when_host_is_unavailable(host: _FakeHost) -> None:
    host.commit_error = RuntimeError("host down")
    resolved = await _resolve([HumanMessage(content="你好")], builds=[])
    assert resolved is not None and resolved.snapshot == "snapshot-1"
    assert (
        await resolve_context_cycle(
            thread_id="", messages=[], current=None, build_snapshot=_snapshot_builder([]), profile=_PROFILE
        )
        is None
    )


@pytest.mark.asyncio
async def test_new_cycle_records_the_mode_profile(host: _FakeHost) -> None:
    first = await _resolve([HumanMessage(content="你好")], builds=[])
    assert first is not None
    assert first.baseline == {"instructions": "sha256:i", MODE_PROFILE_KEY: _PROFILE}
    assert cycle_mode_profile(first) == _PROFILE


@pytest.mark.asyncio
async def test_switching_chat_and_agent_keeps_the_cycle(host: _FakeHost) -> None:
    builds: list[int] = []
    first = await _resolve([HumanMessage(content="你好")], builds=builds)
    chat = {**_PROFILE, "chat_mode": "chat", "plugin_studio_enabled": True, "mode_signature": "chat"}
    assert await _resolve([HumanMessage(content="你好")], builds=builds, profile=chat) == first
    assert builds == [1]


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["harness", "model_supports_vision"])
async def test_complex_or_vision_change_opens_a_new_cycle(host: _FakeHost, field: str) -> None:
    builds: list[int] = []
    first = await _resolve([HumanMessage(content="你好")], builds=builds)
    changed = {**_PROFILE, field: True}
    second = await _resolve([HumanMessage(content="你好")], current=first.to_payload(), builds=builds, profile=changed)
    assert second is not None and second.cycle_id != first.cycle_id
    assert cycle_mode_profile(second) == changed


def test_cycles_without_a_profile_are_rebuilt() -> None:
    legacy = start_cycle(anchor="", snapshot="s", baseline={"plugins": None})
    assert needs_new_cycle(legacy, "", _PROFILE)
    assert not needs_new_cycle(legacy, "")


def test_frozen_mode_state_uses_the_cycle_start_mode() -> None:
    frozen = {**_PROFILE, "chat_mode": "chat", "plugin_studio_enabled": True}
    cycle = start_cycle(anchor="", snapshot="s", baseline={MODE_PROFILE_KEY: frozen})
    state = {"chat_mode": "agent", "plugin_studio_enabled": False, "context_cycle": cycle.to_payload()}
    assert frozen_mode_state(state) == {**state, "chat_mode": "chat", "plugin_studio_enabled": True}
    assert frozen_mode_state({"chat_mode": "agent"}) == {"chat_mode": "agent"}
