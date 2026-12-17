"""轮次入口读 Host cache 边界失败时，整轮按无边界继续而不是 500。"""

from __future__ import annotations

import httpx
import pytest

from app.agent.context import cache_boundary_lineage
from app.api.agent.invocation import prepare_invocation
from app.api.agent.test_invocation_cache_boundary import (  # noqa: F401 - autouse fixture
    MessageRequest,
    _isolate_prepare_invocation,
)


def _timeout_proxy():
    class TimeoutProxy:
        def __init__(self, _base_url: str):
            pass

        async def read_cache_boundary(self, _thread_id: str):
            raise httpx.ReadTimeout("timed out")

        async def read_context_cycle(self, _thread_id: str):
            return None

    return TimeoutProxy


@pytest.mark.asyncio
async def test_cache_boundary_read_timeout_does_not_fail_the_turn(monkeypatch, caplog) -> None:
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _timeout_proxy())
    invocation = await prepare_invocation(MessageRequest(thread_id="thread-degrade", content="hi", cache_epoch=4))
    state = invocation.initial_state
    assert state["cache_epoch"] == 4
    assert state["cache_snapshot"] == {}
    assert "history_rewritten" not in state["cache_boundary_reasons"]
    assert "ReadTimeout" in caplog.text


@pytest.mark.asyncio
async def test_new_turn_clears_unpersisted_lineage(monkeypatch) -> None:
    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", _timeout_proxy())
    cache_boundary_lineage._unpersisted["thread-degrade"] = cache_boundary_lineage.UnpersistedLineage(1, 2)
    await prepare_invocation(MessageRequest(thread_id="thread-degrade", content="hi"))
    assert cache_boundary_lineage.unpersisted_lineage("thread-degrade") is None
