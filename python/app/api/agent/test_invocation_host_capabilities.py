"""请求级宿主能力：周期内能力变化写进 head 的 mode 键，不算缓存边界、不开新周期。"""

from __future__ import annotations

import pytest

from app.agent.context.context_cycle import MODE_PROFILE_KEY, mode_profile, start_cycle
from app.agent.services.host_capability_policy import (
    AVAILABLE,
    CAPABILITY_FIELDS,
    HOST_CAPABILITIES_KEY,
    SCREEN_CAPTURE,
)
from app.api.agent.contracts import HistoryItem
from app.api.agent.contracts import MessageRequest as _MessageRequest
from app.api.agent.invocation import prepare_invocation
from app.tools.memory_tools import LongTermMemory

_ALL = {name: AVAILABLE for name in CAPABILITY_FIELDS}
_NO_SCREEN = {**_ALL, SCREEN_CAPTURE: "no_display"}
_BASE = {"chat_mode": "agent", "mode_signature": "agent:lite"}


class MessageRequest(_MessageRequest):
    model_key: str = "test-model"


def _proxy(cycle: dict | None):
    class Proxy:
        def __init__(self, _base_url: str):
            pass

        async def read_cache_boundary(self, _thread_id: str):
            return {"cache_epoch": 5, "mode_signature": "agent:lite"}

        async def read_context_cycle(self, _thread_id: str):
            return cycle

    return Proxy


@pytest.fixture
def mode_calls(monkeypatch) -> list[dict]:
    calls: list[dict] = []

    async def fake_image_support(*_args, **_kwargs):
        return [], ""

    async def fake_vision_support(*_args, **_kwargs):
        return False, {}

    async def fake_memory(_thread_id: str) -> LongTermMemory:
        return LongTermMemory()

    async def fake_scope(previous: str):
        return {"scope": "full"}, previous or "sha256:scope", False

    async def fake_project_instructions(_thread_id: str, **_kwargs):
        return {"content": "", "fingerprint": "", "source_path": "", "source_kind": "", "byte_count": 0}

    async def mode_value(_builder, _tools, *, frozen, live):
        calls.append({"frozen": frozen, "live": live})
        return "宿主能力变了"

    monkeypatch.setattr("app.api.agent.invocation._resolve_image_support", fake_image_support)
    monkeypatch.setattr("app.api.agent.invocation.resolve_model_vision_support", fake_vision_support)
    monkeypatch.setattr("app.api.agent.invocation.load_long_term_memory", fake_memory)
    monkeypatch.setattr("app.api.agent.invocation.create_scope_snapshot", fake_scope)
    monkeypatch.setattr("app.api.agent.invocation.load_project_instructions", fake_project_instructions)
    monkeypatch.setattr("app.api.agent.invocation.mode_value", mode_value)
    monkeypatch.setattr("app.api.agent.invocation.registered_tools", lambda: [])
    monkeypatch.setattr("app.api.agent.invocation._get_engine", lambda: None)
    return calls


def _cycle(capabilities: dict[str, str] | None) -> dict:
    state = {**_BASE, HOST_CAPABILITIES_KEY: capabilities} if capabilities is not None else _BASE
    return start_cycle(anchor="", snapshot="快照", baseline={MODE_PROFILE_KEY: mode_profile(state)}).to_payload()


def _request(capabilities: dict[str, str] | None) -> MessageRequest:
    return MessageRequest(
        thread_id="thread-caps",
        content="继续",
        mode_signature="agent:lite",
        cache_epoch=5,
        # 非首轮要带上一轮的结构指纹，否则按 missing_structure_fingerprint 保守推进 epoch，测不到能力变化本身。
        previous_structure_fingerprint="sha256:structure",
        history=[HistoryItem(role="user", content="earlier"), HistoryItem(role="assistant", content="ok")],
        host_capabilities=capabilities,
    )


@pytest.mark.asyncio
async def test_lost_screen_goes_to_the_mode_key_inside_the_cycle(monkeypatch, mode_calls) -> None:
    cycle = _cycle(_ALL)
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _proxy(cycle))

    invocation = await prepare_invocation(_request(_NO_SCREEN))

    state = invocation.initial_state
    assert state[HOST_CAPABILITIES_KEY] == _NO_SCREEN
    assert state["context_cycle"]["cycle_id"] == cycle["cycle_id"]
    assert state["cache_epoch"] == 5
    assert state["mode_signature"] == "agent:lite"
    assert "mode_signature_changed" not in state["cache_boundary_reasons"]
    assert "\nmode: 宿主能力变了\n" in invocation.effective_content
    assert [call["live"][HOST_CAPABILITIES_KEY] for call in mode_calls] == [_NO_SCREEN]


@pytest.mark.asyncio
async def test_same_capabilities_leave_the_mode_key_alone(monkeypatch, mode_calls) -> None:
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _proxy(_cycle(_NO_SCREEN)))

    invocation = await prepare_invocation(_request(dict(_NO_SCREEN)))

    assert "\nmode:" not in invocation.effective_content
    assert mode_calls == []


@pytest.mark.asyncio
async def test_old_host_and_old_cycle_leave_the_mode_key_alone(monkeypatch, mode_calls) -> None:
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _proxy(_cycle(None)))

    invocation = await prepare_invocation(_request(None))

    assert invocation.initial_state[HOST_CAPABILITIES_KEY] is None
    assert "\nmode:" not in invocation.effective_content
    assert mode_calls == []
