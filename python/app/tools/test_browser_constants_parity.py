"""get_text 的模型软上限必须 ≤ 宿主 DOM 结果硬上限（两层上限有意不同，不断言相等）。"""

from __future__ import annotations

import re
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

from app.tools.browser_constants import BROWSER_GET_TEXT_MODEL_MAX_CHARS
from app.tools.browser_tool import browser

_REPO_ROOT = Path(__file__).resolve().parents[3]
_RUST_FILE = _REPO_ROOT / "src-tauri" / "src" / "agent_browser" / "mod.rs"
_RUST_CONST = re.compile(r"pub const DOM_RESULT_MAX_CHARS: usize = ([0-9_]+);")
_OVERFLOW = 1


def _host_hard_limit() -> int:
    match = _RUST_CONST.search(_RUST_FILE.read_text(encoding="utf-8"))
    assert match is not None, "DOM_RESULT_MAX_CHARS not found in agent_browser/mod.rs"
    return int(match.group(1).replace("_", ""))


def test_model_soft_limit_does_not_exceed_host_hard_limit() -> None:
    assert 0 < BROWSER_GET_TEXT_MODEL_MAX_CHARS <= _host_hard_limit()


async def _get_text(text: str) -> str:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_get_text = AsyncMock(return_value={"text": text})
        return await browser.ainvoke({"action": "text"})


@pytest.mark.asyncio
async def test_get_text_at_soft_limit_is_returned_verbatim() -> None:
    text = "a" * BROWSER_GET_TEXT_MODEL_MAX_CHARS
    assert await _get_text(text) == text


@pytest.mark.asyncio
async def test_get_text_over_soft_limit_is_truncated_with_notice() -> None:
    total = BROWSER_GET_TEXT_MODEL_MAX_CHARS + _OVERFLOW
    result = await _get_text("a" * total)
    assert result.startswith("a" * BROWSER_GET_TEXT_MODEL_MAX_CHARS)
    assert f"共 {total} 字符" in result
