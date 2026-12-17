"""旁路出口 `chat_post`：DAB 租约必须带缓存协调器字段才发，本地核心不校验、直接调进程内组件。"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from app.agent.context.cache_boundary import build_isolated_cache_decision, cache_decision_wire_fields
from app.llm.core import client as core_client
from app.llm.core import constants as c
from app.llm.core.cache_wire_guard import CACHE_DECISION_WIRE_KEYS
from app.llm.core.client import CoreError
from app.llm.core.routing import chat_post
from app.llm.core.test_core_runs import FakeCore


def _dab(*, local: bool) -> SimpleNamespace:
    lease = SimpleNamespace(is_local_core=local, agent_backend_url="http://127.0.0.1:1", token="t")
    return SimpleNamespace(lease=lease, api_base="https://dab.invalid/api", headers={})


def _decision():
    return build_isolated_cache_decision(
        base_namespace="probe", role="probe", system_content="s", messages=[], model_key="m-1"
    )


def test_wire_keys_cover_what_wire_fields_writes() -> None:
    fields = cache_decision_wire_fields(_decision(), purpose="probe")
    assert set(CACHE_DECISION_WIRE_KEYS) == set(fields) - {"extra"}


def test_dab_payload_without_coordinator_fields_is_refused() -> None:
    client = MagicMock(spec=httpx.AsyncClient)
    client.post = AsyncMock()
    with pytest.raises(ValueError, match="coordinator wire fields"):
        asyncio.run(chat_post(client, _dab(local=False), {"model_key": "m-1", "messages": []}))
    client.post.assert_not_awaited()


def test_dab_payload_with_coordinator_fields_is_sent() -> None:
    client = MagicMock(spec=httpx.AsyncClient)
    client.post = AsyncMock(return_value=httpx.Response(200, json={}))
    payload = {"model_key": "m-1", "messages": [], **cache_decision_wire_fields(_decision(), purpose="probe")}
    resp = asyncio.run(chat_post(client, _dab(local=False), payload))
    assert resp.status_code == 200
    assert client.post.await_args.args[0] == "https://dab.invalid/api/llm/chat"


_TITLE_EXTRA = {"purpose": "thread_title"}


def _local_post(core: FakeCore | None, extra: dict | None = None) -> httpx.Response:
    client = MagicMock(spec=httpx.AsyncClient)
    client.post = AsyncMock()
    payload = {"model_key": "m-1", "messages": [], "conversation_id": "thread-1", "extra": extra or _TITLE_EXTRA}

    async def go() -> httpx.Response:
        core_client.clear()
        if core is not None:
            core_client.install(core)
        try:
            return await chat_post(client, _dab(local=True), payload)
        finally:
            core_client.clear()

    resp = asyncio.run(go())
    client.post.assert_not_awaited()
    return resp


def test_local_payload_goes_to_the_component_and_comes_back_dab_shaped() -> None:
    core = FakeCore()
    resp = _local_post(core)
    assert resp.status_code == 200
    assert resp.json()["choices"][0]["message"]["content"] == "hello"
    assert core.contexts[0].caller == "thread-1"
    assert core.contexts[0].purpose == "thread_title"


def test_local_failures_come_back_as_common_response() -> None:
    resp = _local_post(FakeCore(error=CoreError("PROVIDER_QUOTA_EXHAUSTED", "m", status=429, retryable=False)))
    assert resp.status_code == 429
    assert resp.json() == {
        "success": False,
        "error_code": "PROVIDER_QUOTA_EXHAUSTED",
        "message": "m",
        "retryable": False,
    }
    assert _local_post(None).json()["error_code"] == core_client.CODE_NOT_READY


def test_memory_maintenance_failure_is_returned_without_switching_models() -> None:
    """Q-554：记忆维护失败时只调一次、模型不变、直接回错；用量按宿主调用编号记。"""
    core = FakeCore(error=CoreError("UPSTREAM_TIMEOUT", "t", status=504, retryable=True))
    extra = {"purpose": c.PURPOSE_MEMORY_MAINTENANCE, "caller": "mem-call-1"}
    resp = _local_post(core, extra)
    assert resp.status_code == 504
    assert resp.json()["error_code"] == "UPSTREAM_TIMEOUT"
    assert [body["model"] for body in core.bodies] == ["m-1"]
    assert [(ctx.caller, ctx.purpose) for ctx in core.contexts] == [("mem-call-1", c.PURPOSE_MEMORY_MAINTENANCE)]
