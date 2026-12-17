"""Plan 模式往返的 cache epoch 现状（0.4.5 任务八 P1-d，只读核实，不改行为）。

Host 每轮把 canonical ``plan`` 写回 thread.mode_signature，而 ``ABSORBED_MODE_SIGNATURES``
不含 ``plan``：lite→plan 与 plan→lite（执行方案）两次切换各推进一次 epoch。
这里按当前实际行为断言，作为后续 P3（plan 轮不回写 mode_signature）的对照基线；
P3 落地时应同步改写这些断言，而不是删除。
"""

from __future__ import annotations

import pytest

from app.api.agent.contracts import HistoryItem
from app.api.agent.contracts import MessageRequest as _MessageRequest
from app.api.agent.invocation import prepare_invocation
from app.api.agent.test_invocation_cache_boundary import (
    _isolate_prepare_invocation,  # noqa: F401 —— autouse fixture，导入即生效
)

_STRUCTURE_FP = "sha256:structure"
_BASE_EPOCH = 7
_PLAN_ID = "plan-1"


class MessageRequest(_MessageRequest):
    model_key: str = "test-model"


def _host_with_signature(signature: str):
    class HostProxy:
        def __init__(self, _base_url: str):
            pass

        async def read_cache_boundary(self, _thread_id: str):
            return {
                "cache_epoch": _BASE_EPOCH,
                "structure_fingerprint": _STRUCTURE_FP,
                "scope_fingerprint": "sha256:scope",
                "model_config_fingerprint": "",
                "mode_signature": signature,
                "cache_snapshot": {"structure_fingerprint": _STRUCTURE_FP},
            }

        async def read_context_cycle(self, _thread_id: str):
            return None

    return HostProxy


def _request(**overrides) -> MessageRequest:
    fields = {
        "thread_id": "thread",
        "content": "next",
        "cache_epoch": _BASE_EPOCH,
        "harness": False,
        "history": [HistoryItem(role="user", content="earlier")],
        "previous_structure_fingerprint": _STRUCTURE_FP,
    }
    fields.update(overrides)
    return MessageRequest(**fields)


@pytest.mark.asyncio
async def test_entering_plan_from_lite_rotates_epoch_once(monkeypatch) -> None:
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _host_with_signature("agent:lite"))
    state = (await prepare_invocation(_request(chat_mode="plan"))).initial_state

    assert state["mode_signature"] == "plan"
    assert state["cache_boundary_reasons"] == ["mode_signature_changed"]
    assert state["cache_epoch"] == _BASE_EPOCH + 1


@pytest.mark.asyncio
async def test_executing_plan_back_in_lite_rotates_epoch_again(monkeypatch) -> None:
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _host_with_signature("plan"))
    invocation = await prepare_invocation(
        _request(chat_mode="agent", plan_context={"plan_id": _PLAN_ID, "todos": [{"id": "t1", "content": "step"}]})
    )
    state = invocation.initial_state

    assert invocation.confirmed_plan is not None
    assert state["mode_signature"] == "agent:lite"
    assert state["cache_boundary_reasons"] == ["mode_signature_changed"]
    assert state["cache_epoch"] == _BASE_EPOCH + 1


@pytest.mark.asyncio
async def test_staying_in_plan_does_not_rotate(monkeypatch) -> None:
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _host_with_signature("plan"))
    state = (await prepare_invocation(_request(chat_mode="plan"))).initial_state

    assert state["cache_boundary_reasons"] == []
    assert state["cache_epoch"] == _BASE_EPOCH
