"""`analyze_image` / `analyze_images` 多模态守卫单测。

主模型支持多模态时工具入口直接让模型改用 view_image，不发 vision 请求；
不支持或字段缺失时照常执行；底层 `call_vision` 不受守卫影响。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.tools import image_analysis
from app.tools.image_analysis_constants import (
    ANALYZE_IMAGE_USE_VIEW_IMAGE,
    ANALYZE_IMAGE_USE_VIEW_IMAGE_MESSAGE,
    MODEL_SUPPORTS_VISION_METADATA_KEY,
)

_PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
_VISION_ANSWER = "vision answer"


@pytest.fixture
def image_path(tmp_path: Path) -> str:
    path = tmp_path / "shot.png"
    path.write_bytes(_PNG_BYTES)
    return str(path)


def _config(metadata: dict[str, Any] | None) -> dict[str, Any]:
    return {} if metadata is None else {"metadata": metadata}


async def _invoke(tool_name: str, image_path: str, metadata: dict[str, Any] | None) -> str:
    if tool_name == "analyze_image":
        return await image_analysis.analyze_image.ainvoke({"path": image_path}, config=_config(metadata))
    return await image_analysis.analyze_images.ainvoke({"paths": [image_path]}, config=_config(metadata))


@pytest.mark.asyncio
@pytest.mark.parametrize("tool_name", ["analyze_image", "analyze_images"])
async def test_multimodal_model_is_redirected_to_view_image(tool_name: str, image_path: str) -> None:
    vision = AsyncMock(return_value=_VISION_ANSWER)
    client = MagicMock()
    with patch.object(image_analysis, "call_vision", vision), patch.object(image_analysis, "cloud_client", client):
        result = await _invoke(tool_name, image_path, {MODEL_SUPPORTS_VISION_METADATA_KEY: True})

    payload = json.loads(result)
    assert payload["error"]["code"] == ANALYZE_IMAGE_USE_VIEW_IMAGE
    assert payload["error"]["message"] == ANALYZE_IMAGE_USE_VIEW_IMAGE_MESSAGE
    vision.assert_not_called()
    client.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("tool_name", ["analyze_image", "analyze_images"])
@pytest.mark.parametrize(
    "metadata",
    [
        {MODEL_SUPPORTS_VISION_METADATA_KEY: False},
        {"model_config": {}},
        None,
    ],
    ids=["text_only_model", "field_missing", "no_metadata"],
)
async def test_non_multimodal_or_unknown_runs_vision(
    tool_name: str, metadata: dict[str, Any] | None, image_path: str
) -> None:
    vision = AsyncMock(return_value=_VISION_ANSWER)
    with patch.object(image_analysis, "call_vision", vision):
        result = await _invoke(tool_name, image_path, metadata)

    assert result == _VISION_ANSWER
    vision.assert_awaited_once()


@pytest.mark.asyncio
async def test_internal_call_vision_batch_is_not_guarded() -> None:
    """守卫只在 @tool 入口：内部路径直接调底层函数，不读运行 metadata，照常请求 vision 模型。"""
    vision = AsyncMock(return_value=_VISION_ANSWER)
    with patch.object(image_analysis, "call_vision", vision):
        result = await image_analysis.call_vision_batch(["data:image/png;base64,AA=="], "describe")

    assert result == _VISION_ANSWER
    vision.assert_awaited_once()
