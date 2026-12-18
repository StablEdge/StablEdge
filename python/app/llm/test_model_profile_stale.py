"""`get_model_profile` 拉取失败时沿用旧画像的测试；拉取全部打桩，不发网络请求。"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any
from unittest import mock

import httpx
import pytest

from app.llm import engine as engine_mod
from app.llm.constants import PROFILE_FAILURE_HTTP_STATUS, PROFILE_FAILURE_TIMEOUT, PROFILE_STALE_MAX_AGE_SECONDS
from app.llm.engine import _PROFILE_CACHE_TTL, LLMEngine

MODEL_KEY = "anthropic/opus-5-5"
PROFILE = {"supports_multimodal": True, "context_window": 400_000}
SECRET_TOKEN = "secret-token-value"
API_BASE = "https://dab.example/api/v1/private-path"


class _Resp:
    def __init__(self, status_code: int, body: Any = None) -> None:
        self.status_code = status_code
        self._body = body

    def json(self) -> Any:
        return self._body


class _Harness:
    """打桩 DAB 拉取与 monotonic 时钟；`outcome` 为 _Resp 或要抛出的异常。"""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.now = 1_000.0
        self.outcome: _Resp | Exception = _Resp(200, {"profile": PROFILE})
        self.calls = 0

        async def _dab() -> SimpleNamespace:
            return SimpleNamespace(api_base=API_BASE, headers={"Authorization": f"Bearer {SECRET_TOKEN}"})

        harness = self

        class _Client:
            async def get(self, url: str, headers: dict | None = None) -> _Resp:
                harness.calls += 1
                if isinstance(harness.outcome, Exception):
                    raise harness.outcome
                return harness.outcome

        @asynccontextmanager
        async def _cloud_client(*, timeout: float) -> AsyncIterator[_Client]:
            yield _Client()

        monkeypatch.setattr(engine_mod, "try_remote_dab_context", _dab)
        monkeypatch.setattr(engine_mod, "cloud_client", _cloud_client)
        monkeypatch.setattr(engine_mod.time, "monotonic", lambda: self.now)

    def advance(self, seconds: float) -> None:
        self.now += seconds


@pytest.fixture
def harness(monkeypatch: pytest.MonkeyPatch) -> _Harness:
    return _Harness(monkeypatch)


def _engine() -> LLMEngine:
    return LLMEngine(proxy=mock.Mock())


def _expire_ttl(harness: _Harness) -> None:
    harness.advance(_PROFILE_CACHE_TTL + 1)


@pytest.mark.asyncio
async def test_first_fetch_failure_returns_empty(harness: _Harness) -> None:
    engine = _engine()
    harness.outcome = _Resp(503)
    assert await engine.get_model_profile(MODEL_KEY) == {}
    assert engine.is_profile_stale(MODEL_KEY) is False


@pytest.mark.asyncio
async def test_failure_after_success_returns_stale_and_warns(
    harness: _Harness, caplog: pytest.LogCaptureFixture
) -> None:
    engine = _engine()
    assert await engine.get_model_profile(MODEL_KEY) == PROFILE
    _expire_ttl(harness)
    harness.outcome = httpx.ReadTimeout(f"timed out {API_BASE}/model-profile/{MODEL_KEY}")

    with caplog.at_level(logging.WARNING, logger=engine_mod.__name__):
        profile = await engine.get_model_profile(MODEL_KEY)

    assert profile == PROFILE
    assert "_stale" not in profile
    assert engine.is_profile_stale(MODEL_KEY) is True
    assert harness.calls == 2
    text = caplog.text
    assert MODEL_KEY in text and PROFILE_FAILURE_TIMEOUT in text
    assert SECRET_TOKEN not in text and API_BASE not in text


@pytest.mark.asyncio
async def test_http_status_failure_logs_status(harness: _Harness, caplog: pytest.LogCaptureFixture) -> None:
    engine = _engine()
    await engine.get_model_profile(MODEL_KEY)
    _expire_ttl(harness)
    harness.outcome = _Resp(502)
    with caplog.at_level(logging.WARNING, logger=engine_mod.__name__):
        assert await engine.get_model_profile(MODEL_KEY) == PROFILE
    assert PROFILE_FAILURE_HTTP_STATUS in caplog.text and "502" in caplog.text


@pytest.mark.asyncio
async def test_stale_profile_expires_after_max_age(harness: _Harness) -> None:
    engine = _engine()
    await engine.get_model_profile(MODEL_KEY)
    harness.advance(PROFILE_STALE_MAX_AGE_SECONDS + 1)
    harness.outcome = httpx.ConnectError("refused")
    assert await engine.get_model_profile(MODEL_KEY) == {}
    assert engine.is_profile_stale(MODEL_KEY) is False


@pytest.mark.asyncio
async def test_success_refreshes_cache_and_clears_stale(harness: _Harness) -> None:
    engine = _engine()
    await engine.get_model_profile(MODEL_KEY)
    _expire_ttl(harness)
    harness.outcome = _Resp(500)
    await engine.get_model_profile(MODEL_KEY)
    assert engine.is_profile_stale(MODEL_KEY) is True

    refreshed = {"supports_multimodal": True, "context_window": 1_000_000}
    harness.outcome = _Resp(200, {"profile": refreshed})
    assert await engine.get_model_profile(MODEL_KEY) == refreshed
    assert engine.is_profile_stale(MODEL_KEY) is False

    # 刷新同时重置「上次成功时间」：从这次成功起算仍在保留期内。
    harness.advance(PROFILE_STALE_MAX_AGE_SECONDS - _PROFILE_CACHE_TTL)
    harness.outcome = _Resp(500)
    assert await engine.get_model_profile(MODEL_KEY) == refreshed
    calls = harness.calls
    # TTL 内命中缓存，不再拉取。
    harness.outcome = _Resp(200, {"profile": refreshed})
    await engine.get_model_profile(MODEL_KEY)
    await engine.get_model_profile(MODEL_KEY)
    assert harness.calls == calls + 1


@pytest.mark.asyncio
async def test_stale_negative_does_not_block_images_or_drop_profile_metadata(harness: _Harness) -> None:
    from app.api.agent import deps
    from app.api.agent.message_builder import resolve_model_vision_support
    from app.tools.delegate_support import _resolve_subagent_vision

    previous = {**PROFILE, "supports_multimodal": False}
    harness.outcome = _Resp(200, {"profile": previous})
    engine = _engine()
    with mock.patch.object(deps, "_get_engine", return_value=engine):
        assert await resolve_model_vision_support(MODEL_KEY) == (False, previous)
        assert await _resolve_subagent_vision(MODEL_KEY) is False
        _expire_ttl(harness)
        harness.outcome = httpx.ReadTimeout("timeout")
        assert await resolve_model_vision_support(MODEL_KEY) == (True, previous)
        assert await _resolve_subagent_vision(MODEL_KEY) is True
        assert engine.is_profile_stale(MODEL_KEY) is True
        harness.outcome = _Resp(200, {"profile": previous})
        _expire_ttl(harness)
        assert await resolve_model_vision_support(MODEL_KEY) == (False, previous)
        assert engine.is_profile_stale(MODEL_KEY) is False


@pytest.mark.asyncio
async def test_vision_support_holds_on_stale_profile(harness: _Harness) -> None:
    from app.api.agent import deps
    from app.api.agent.message_builder import resolve_model_vision_support

    engine = _engine()
    await engine.get_model_profile(MODEL_KEY)
    _expire_ttl(harness)
    harness.outcome = httpx.ConnectError("refused")

    get_engine: Callable[[], LLMEngine] = lambda: engine  # noqa: E731
    with mock.patch.object(deps, "_get_engine", get_engine):
        supports, profile = await resolve_model_vision_support(MODEL_KEY)

    assert supports is True
    assert profile == PROFILE
    assert engine.is_profile_stale(MODEL_KEY) is True
