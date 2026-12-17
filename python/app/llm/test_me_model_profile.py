"""Me 的能力档案从本地核心目录取窗口（用户 12-14 04:28：窗口改成 1M，用量环和压缩仍按 128K）。

没有 DAB 时 `get_model_profile` 原来恒为 `{}`，压缩判断（`known_context_window`）和用量帧分母都落到默认 128K。
本地目录全部打桩，不起核心、不发网络请求。
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from unittest import mock

import pytest

from app.agent.context.autocompact import known_context_window
from app.agent.context.config import DEFAULT_CONTEXT_WINDOW
from app.llm import engine as engine_mod
from app.llm import model_catalog
from app.llm.engine import LLMEngine

ONE_M = 1_000_000


def _catalog(*items: dict[str, Any]) -> dict[str, Any]:
    return {"models": list(items)}


def _item(key: str, **caps: Any) -> dict[str, Any]:
    return {"model_key": key, "display_name": key, "capabilities": caps}


@pytest.fixture
def no_dab(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _none() -> None:
        return None

    monkeypatch.setattr(engine_mod, "try_remote_dab_context", _none)


def _engine() -> LLMEngine:
    return LLMEngine(proxy=mock.Mock())


@contextmanager
def _local(catalog: Any, *, installed: bool = True) -> Iterator[None]:
    with (
        mock.patch.object(model_catalog.core_client, "is_installed", return_value=installed),
        mock.patch.object(model_catalog, "local_catalog", return_value=catalog),
    ):
        yield


@pytest.mark.asyncio
async def test_me_profile_carries_user_window_from_local_catalog(no_dab: None) -> None:
    catalog = _catalog(_item("minimax-m4", context_window_tokens=ONE_M), _item("small", context_window_tokens=65_536))
    with _local(catalog):
        profile = await _engine().get_model_profile("minimax-m4")
    assert profile == {"context_window": ONE_M}
    # 压缩判断用的窗口跟着走，不再是默认 128K。
    assert known_context_window("minimax-m4", profile.get("context_window")) == ONE_M


@pytest.mark.asyncio
async def test_unknown_window_still_falls_back_to_default(no_dab: None) -> None:
    with _local(_catalog(_item("doubao", is_multimodal=True))):
        profile = await _engine().get_model_profile("doubao")
    assert profile == {}
    assert known_context_window("doubao", profile.get("context_window")) == DEFAULT_CONTEXT_WINDOW


@pytest.mark.asyncio
async def test_model_missing_from_catalog_gets_empty_profile(no_dab: None) -> None:
    with _local(_catalog(_item("other", context_window_tokens=ONE_M))):
        assert await _engine().get_model_profile("minimax-m4") == {}


@pytest.mark.asyncio
async def test_team_edition_without_local_core_is_unchanged(no_dab: None) -> None:
    with _local(_catalog(_item("minimax-m4", context_window_tokens=ONE_M)), installed=False):
        assert await _engine().get_model_profile("minimax-m4") == {}


def test_local_profile_ignores_bad_values_and_catalog_errors() -> None:
    for bad in (0, -1, True, "1000000", None):
        with _local(_catalog(_item("m", context_window_tokens=bad))):
            assert model_catalog.local_model_profile("m") == {}
    with (
        mock.patch.object(model_catalog.core_client, "is_installed", return_value=True),
        mock.patch.object(model_catalog, "local_catalog", side_effect=RuntimeError("down")),
    ):
        assert model_catalog.local_model_profile("m") == {}
