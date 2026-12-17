"""`get_enterprise_prompt_template` 的 prompt-v1 契约测试。

覆盖此前零覆盖的 engine 层分支:ETag 条件请求、expires_at 过期、304、
schema_version / 32 KiB 校验、旧响应形状拒绝，以及 §8 的错误退避。
"""

from __future__ import annotations

import time
from typing import Any
from unittest.mock import patch

import pytest

from app.config import config
from app.credentials.testing import installed_lease
from app.llm.engine import LLMEngine

ETAG = '"prompt:agent:role:rev-42"'


def _engine() -> LLMEngine:
    engine = LLMEngine.__new__(LLMEngine)
    engine._model_cache = {}
    engine._profile_cache = {}
    engine._prompt_template_cache = {}
    engine._prompt_backoff_until = {}
    return engine


class _Resp:
    def __init__(self, status_code: int, json_body: Any = None, headers: dict | None = None):
        self.status_code = status_code
        self._json = json_body
        self.headers = headers or {}

    def json(self) -> Any:
        if self._json is None:
            raise ValueError("no json body")
        return self._json


class _Client:
    """打桩 httpx.AsyncClient;`handler` 收到 (params, headers) 返回 _Resp。"""

    handler = None
    calls: list[tuple[dict, dict]] = []

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self) -> _Client:
        return self

    async def __aexit__(self, *args) -> bool:
        return False

    async def get(self, url, params=None, headers=None) -> _Resp:
        _Client.calls.append((dict(params or {}), dict(headers or {})))
        return type(self).handler(dict(params or {}), dict(headers or {}))


def _template_body(*, ttl: int = 900, content: str = "enterprise role", schema_version: int = 1) -> dict:
    return {
        "schema_version": schema_version,
        "template": {
            "pipeline": "agent",
            "slot": "role",
            "content": content,
            "revision": "rev-42",
            "expires_at": int(time.time()) + ttl,
        },
    }


def _install(handler) -> None:
    _Client.handler = staticmethod(handler)
    _Client.calls = []


@pytest.fixture(autouse=True)
def _backend_configured():
    with (
        installed_lease(agent_backend_url="http://dab.test:5014", token="jwt"),
        patch("app.llm.cloud_http.httpx.AsyncClient", _Client),
    ):
        yield


@pytest.mark.asyncio
async def test_fetch_caches_and_sends_conditional_request_while_fresh() -> None:
    def handler(params, headers):
        if headers.get("If-None-Match") == ETAG:
            return _Resp(304, headers={"etag": ETAG})
        return _Resp(200, _template_body(), {"etag": ETAG})

    _install(handler)
    engine = _engine()

    first = await engine.get_enterprise_prompt_template("agent", "role")
    second = await engine.get_enterprise_prompt_template("agent", "role")

    assert first is not None and first["content"] == "enterprise role"
    assert second is not None and second["content"] == "enterprise role"
    # 首轮无条件请求，缓存仍有效的第二轮才带 If-None-Match。
    assert [bool(h.get("If-None-Match")) for _, h in _Client.calls] == [False, True]


@pytest.mark.asyncio
async def test_expired_cache_refetches_unconditionally_instead_of_dying_on_304() -> None:
    """回归:过期副本继续带 ETag 会被 304 永久挡在外面，只能回落 built-in。"""

    def handler(params, headers):
        if headers.get("If-None-Match") == ETAG:
            return _Resp(304, headers={"etag": ETAG})
        return _Resp(200, _template_body(ttl=1), {"etag": ETAG})

    _install(handler)
    engine = _engine()

    assert await engine.get_enterprise_prompt_template("agent", "role") is not None
    # 手工把副本推过期，避免测试里真的 sleep。
    engine._prompt_template_cache["agent:role"]["expires_at"] = int(time.time()) - 1

    revived = await engine.get_enterprise_prompt_template("agent", "role")

    assert revived is not None and revived["content"] == "enterprise role"
    assert _Client.calls[-1][1].get("If-None-Match") is None


@pytest.mark.asyncio
async def test_304_without_usable_cache_falls_back_to_builtin() -> None:
    _install(lambda params, headers: _Resp(304, headers={"etag": ETAG}))
    engine = _engine()

    assert await engine.get_enterprise_prompt_template("agent", "role") is None


@pytest.mark.asyncio
async def test_new_shape_request_omits_legacy_agent_name() -> None:
    """全局 `agent_name` 记录没有企业隔离，新形状请求不得把它拽进来。"""
    _install(lambda params, headers: _Resp(200, {"schema_version": 1, "template": None}))
    engine = _engine()

    await engine.get_enterprise_prompt_template("chat", "role")

    assert _Client.calls[0][0] == {"pipeline": "chat", "slot": "role"}


@pytest.mark.asyncio
async def test_legacy_response_shape_is_not_treated_as_enterprise_template() -> None:
    _install(lambda params, headers: _Resp(200, {"prompt": {"agent_name": "desktop", "prompt_text": "global prompt"}}))
    engine = _engine()

    assert await engine.get_enterprise_prompt_template("chat", "role") is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [
        {"schema_version": 1, "template": None},
        {"schema_version": 2, "template": {"content": "x", "expires_at": int(time.time()) + 900}},
        {"schema_version": 1, "template": {"content": "   ", "expires_at": int(time.time()) + 900}},
        {"schema_version": 1, "template": {"content": "x"}},
        {"schema_version": 1, "template": {"content": "x", "expires_at": int(time.time()) - 1}},
        {
            "schema_version": 1,
            "template": {"content": "中" * (11 * 1024), "expires_at": int(time.time()) + 900},
        },
    ],
    ids=["not-configured", "bad-schema", "blank", "no-expiry", "already-expired", "over-32-kib"],
)
async def test_off_contract_responses_fall_back_to_builtin(body) -> None:
    _install(lambda params, headers: _Resp(200, body))
    engine = _engine()

    assert await engine.get_enterprise_prompt_template("agent", "role") is None


@pytest.mark.asyncio
async def test_32_kib_boundary_is_accepted() -> None:
    content = "a" * (32 * 1024)
    _install(lambda params, headers: _Resp(200, _template_body(content=content)))
    engine = _engine()

    template = await engine.get_enterprise_prompt_template("agent", "role")

    assert template is not None and len(template["content"]) == 32 * 1024


@pytest.mark.asyncio
async def test_unconfigured_slot_backs_off_instead_of_refetching_every_turn() -> None:
    _install(lambda params, headers: _Resp(200, {"schema_version": 1, "template": None}))
    engine = _engine()

    for _ in range(3):
        assert await engine.get_enterprise_prompt_template("agent", "role") is None

    assert len(_Client.calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [400, 403, 404, 429, 503])
async def test_error_statuses_back_off(status: int) -> None:
    _install(lambda params, headers: _Resp(status))
    engine = _engine()

    assert await engine.get_enterprise_prompt_template("agent", "role") is None
    assert await engine.get_enterprise_prompt_template("agent", "role") is None
    assert len(_Client.calls) == 1


@pytest.mark.asyncio
async def test_401_retries_next_turn_for_credential_refresh() -> None:
    _install(lambda params, headers: _Resp(401))
    engine = _engine()

    await engine.get_enterprise_prompt_template("agent", "role")
    await engine.get_enterprise_prompt_template("agent", "role")

    assert len(_Client.calls) == 2


@pytest.mark.asyncio
async def test_transport_failure_keeps_unexpired_cache() -> None:
    state = {"fail": False}

    def handler(params, headers):
        if state["fail"]:
            raise RuntimeError("connection reset")
        return _Resp(200, _template_body(), {"etag": ETAG})

    _install(handler)
    engine = _engine()

    assert await engine.get_enterprise_prompt_template("agent", "role") is not None
    state["fail"] = True
    offline = await engine.get_enterprise_prompt_template("agent", "role")

    assert offline is not None and offline["content"] == "enterprise role"

    engine._prompt_template_cache["agent:role"]["expires_at"] = int(time.time()) - 1
    assert await engine.get_enterprise_prompt_template("agent", "role") is None


@pytest.mark.asyncio
async def test_revoked_template_clears_cache() -> None:
    state = {"revoked": False}

    def handler(params, headers):
        if state["revoked"]:
            return _Resp(200, {"schema_version": 1, "template": None})
        return _Resp(200, _template_body(), {"etag": ETAG})

    _install(handler)
    engine = _engine()

    assert await engine.get_enterprise_prompt_template("agent", "role") is not None
    state["revoked"] = True
    engine._prompt_template_cache["agent:role"]["expires_at"] = int(time.time()) - 1

    assert await engine.get_enterprise_prompt_template("agent", "role") is None
    assert "agent:role" not in engine._prompt_template_cache


@pytest.mark.asyncio
async def test_agent_role_resolve_issues_one_new_shape_request_then_legacy() -> None:
    """一次 agent/role 解析最多一次新契约请求 + 一次 legacy 回退，不重复。"""
    from app.agent.prompts.resolver import PromptResolver, PromptSource

    def handler(params, headers):
        if "pipeline" in params:
            return _Resp(200, {"schema_version": 1, "template": None})
        return _Resp(200, {"prompt": {"prompt_text": "legacy desktop role"}})

    _install(handler)
    config.prompt_overrides = []
    engine = _engine()

    resolved = await PromptResolver(engine).resolve("agent", "role", "builtin role")

    assert resolved.source is PromptSource.ENTERPRISE
    assert resolved.content == "legacy desktop role"
    assert [params for params, _ in _Client.calls] == [
        {"pipeline": "agent", "slot": "role"},
        {"agent_name": "desktop"},
    ]
