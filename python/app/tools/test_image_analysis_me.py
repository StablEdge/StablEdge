"""Me 形态没有后端 vision 路由别名：图像分析槽没设时不发请求，直接告诉模型去哪设。"""

from __future__ import annotations

import pytest

from app.flavor import FLAVOR_ENV, FLAVOR_ME
from app.tools import image_analysis


def _config(slots: dict[str, str]) -> dict:
    return {"metadata": {"model_config": slots}}


def test_me_without_vision_slot_resolves_to_none(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(FLAVOR_ENV, FLAVOR_ME)
    assert image_analysis._resolve_vision_model(_config({"agent": "a/agent"})) is None
    assert image_analysis._resolve_vision_model(_config({"vision": ""})) is None
    assert image_analysis._resolve_vision_model(None) is None


def test_me_with_vision_slot_uses_it(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(FLAVOR_ENV, FLAVOR_ME)
    assert image_analysis._resolve_vision_model(_config({"vision": "v/pro"})) == "v/pro"


def test_team_still_falls_back_to_routed_alias(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(FLAVOR_ENV, raising=False)
    assert image_analysis._resolve_vision_model(_config({"agent": "a/agent"})) == "vision"


@pytest.mark.asyncio
async def test_me_tools_answer_without_calling_vision(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(FLAVOR_ENV, FLAVOR_ME)

    async def _boom(*_args, **_kwargs):
        raise AssertionError("must not call the vision model")

    monkeypatch.setattr(image_analysis, "call_vision", _boom)
    monkeypatch.setattr(image_analysis, "call_vision_batch", _boom)
    monkeypatch.setattr(image_analysis, "_read_image_file", lambda _path: (b"\x89PNG", "image/png"))
    config = _config({"agent": "a/agent"})
    single = await image_analysis.analyze_image.ainvoke({"path": "x.png"}, config=config)
    batch = await image_analysis.analyze_images.ainvoke({"paths": ["x.png"]}, config=config)
    assert single == batch == image_analysis.ME_NO_VISION_MODEL_MESSAGE
