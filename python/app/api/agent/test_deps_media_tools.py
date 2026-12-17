"""生图与音视频转写：团队版照挂，Me 0.4.6 不挂（用户定，0.4.7 me/media-046 再开）。"""

from __future__ import annotations

import pytest

from app.api.agent import deps
from app.flavor import FLAVOR_ENV, FLAVOR_ME
from app.tools.creative_image import ALL_CREATIVE_IMAGE_TOOLS
from app.tools.transcribe_media_tool import ALL_TRANSCRIBE_MEDIA_TOOLS

MEDIA_NAMES = {tool.name for tool in [*ALL_CREATIVE_IMAGE_TOOLS, *ALL_TRANSCRIBE_MEDIA_TOOLS]}


def _names() -> set[str]:
    return {tool.name for tool in deps._get_base_tools()}


def test_team_build_mounts_media_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(FLAVOR_ENV, raising=False)
    assert MEDIA_NAMES <= _names()


def test_me_build_drops_media_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(FLAVOR_ENV, FLAVOR_ME)
    names = _names()
    assert "transcribe_media" in MEDIA_NAMES and "creative_image" in MEDIA_NAMES
    assert not MEDIA_NAMES & names
    assert {"pdf_read", "view_image"} <= names
