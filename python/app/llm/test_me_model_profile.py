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
from app.api.agent import deps
from app.api.agent.contracts import ImageAttachment, MessageRequest
from app.api.agent.message_builder import _resolve_image_support, resolve_model_vision_support
from app.llm import engine as engine_mod
from app.llm import model_catalog
from app.llm.core.catalog import catalog_payload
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
    assert profile == {"supports_multimodal": True}
    assert known_context_window("doubao", profile.get("context_window")) == DEFAULT_CONTEXT_WINDOW


@pytest.mark.asyncio
@pytest.mark.parametrize("flag", [True, False, None, "false", "true", 1, 0])
async def test_me_image_support_uses_only_explicit_booleans(
    flag: object, no_dab: None, caplog: pytest.LogCaptureFixture
) -> None:
    caps = {"is_multimodal": flag, "context_window_tokens": ONE_M, "tools": False}
    catalog = catalog_payload({"items": [{"model_id": "probe", "capabilities": caps}]})
    att = ImageAttachment(path="probe.png", name="probe.png")
    req = MessageRequest(thread_id="t-me", content="看图", model_key="probe", image_attachments=[att])
    with _local(catalog), mock.patch.object(deps, "_get_engine", return_value=_engine()) as get_engine:
        vision = await resolve_model_vision_support("probe")
        images, notice = await _resolve_image_support(req, "probe", vision=vision)
    get_engine.assert_called_once_with()
    supported, profile = vision
    expected = {"context_window": ONE_M, "supports_tools": False}
    if isinstance(flag, bool):
        expected["supports_multimodal"] = flag
    assert profile == expected
    assert supported is (flag is not False)
    if supported:
        assert images == [att] and not notice
    else:
        assert images is None and "1 image(s)" in notice
        assert flag is False
        assert "supports_multimodal=false" in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "profile", [None, {}, [], "bad profile", {"supports_multimodal": 0}, {"supports_multimodal": "false"}]
)
async def test_vision_lookup_only_blocks_boolean_false(profile: object) -> None:
    engine = mock.Mock(get_model_profile=mock.AsyncMock(return_value=profile))
    with mock.patch.object(deps, "_get_engine", return_value=engine):
        assert await resolve_model_vision_support("probe") == (True, profile if isinstance(profile, dict) else {})
    engine.get_model_profile.assert_awaited_once_with("probe")


@pytest.mark.asyncio
async def test_vision_lookup_failure_allows_images_for_parent_and_subagent() -> None:
    from app.tools.delegate_support import _resolve_subagent_vision

    engine = mock.Mock(get_model_profile=mock.AsyncMock(side_effect=TimeoutError))
    with mock.patch.object(deps, "_get_engine", return_value=engine):
        assert await resolve_model_vision_support("probe") == (True, {})
        assert await _resolve_subagent_vision("probe") is True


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
