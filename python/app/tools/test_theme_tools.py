from __future__ import annotations

import json

import httpx
import pytest

from app.agent.services.file_approval import (
    allows_turn_wide,
    requires_agent_safety_confirmation,
    session_approval_key,
)
from app.agent.services.mode_policy import (
    LOW_FREQUENCY_DEFERRED_TOOLS,
    MODE_AGENT,
    MODE_CHAT,
    READONLY_TOOLS,
    is_tool_allowed,
)
from app.tools import theme_tools
from app.tools.theme_constants import (
    THEME_INSPECT_CURRENT_TOOL_NAME,
    THEME_OPEN_PREVIEW_TOOL_NAME,
    THEME_PACK_TOOL_NAME,
    THEME_TOOL_NAMES,
)


def _proxy(**methods):
    class Proxy:
        def __init__(self, _base_url: str) -> None:
            pass

    for name, method in methods.items():
        setattr(Proxy, name, method)
    return Proxy


def _inspect(ok: bool, contrast: list[dict], errors: list[dict] | None = None) -> dict:
    return {
        "path": "D:/work/theme/warm.sdt",
        "bytes": 2048,
        "inspect": {
            "ok": ok,
            "name": {"zh-CN": "暖纸"},
            "base": "both",
            "version": "1.0.0",
            "authorThemeId": "demo.warm",
            "hasLayout": False,
            "preview": {"mime": "image/png", "base64": "A" * 5000},
            "errors": errors or [],
            "report": {
                "droppedTokens": [{"scope": "light", "name": f"--x-{i}", "reason": "不在白名单"} for i in range(50)],
                "droppedFiles": ["notes.txt"],
                "contrast": contrast,
                "warnings": [{"code": "THEME_W", "message": "提醒"}],
                "fonts": [],
            },
            "updateCandidates": [],
        },
    }


def test_schemas_require_action_name_and_paths() -> None:
    assert set(theme_tools.ThemePackInput.model_json_schema()["required"]) == {
        "action_name",
        "source_dir",
        "output_path",
    }
    assert set(theme_tools.ThemeOpenPreviewInput.model_json_schema()["required"]) == {"action_name", "path"}
    assert {tool.name for tool in theme_tools.ALL_THEME_TOOLS} == THEME_TOOL_NAMES


def test_descriptions_say_agent_cannot_apply_or_revert() -> None:
    for tool in theme_tools.ALL_THEME_TOOLS:
        assert "cannot import, apply or revert" in tool.description, tool.name


@pytest.mark.asyncio
async def test_inspect_current_compacts_whitelist(monkeypatch: pytest.MonkeyPatch) -> None:
    async def theme_current(self):
        return {
            "theme": {"themeId": "t1", "manifest": {"id": "demo"}, "assets": [{"hash": "x"}], "layoutApplied": False},
            "tokensVersion": 1,
            "tokens": [
                {"name": "--fg", "group": "text", "kind": "color", "min": None, "max": None, "login": True},
                {"name": "--radius-md", "group": "radius", "kind": "length", "min": 0, "max": 24, "login": True},
                {"name": "--chat-x", "group": "chat", "kind": "percent", "min": 0, "max": 100, "login": False},
            ],
        }

    monkeypatch.setattr(theme_tools, "RustSecurityProxy", _proxy(theme_current=theme_current))
    data = json.loads(await theme_tools.ThemeInspectCurrentTool()._arun("读当前主题"))
    assert data["active"] == {"themeId": "t1", "layoutApplied": False, "manifest": {"id": "demo"}}
    assert data["tokens"]["text"] == ["--fg color login"]
    assert data["tokens"]["radius"] == ["--radius-md length 0..24px login"]
    assert data["tokens"]["chat"] == ["--chat-x percent 0..100%"]


@pytest.mark.asyncio
async def test_inspect_current_official_theme_has_no_active(monkeypatch: pytest.MonkeyPatch) -> None:
    async def theme_current(self):
        return {"theme": None, "tokensVersion": 1, "tokens": []}

    monkeypatch.setattr(theme_tools, "RustSecurityProxy", _proxy(theme_current=theme_current))
    data = json.loads(await theme_tools.ThemeInspectCurrentTool()._arun("读当前主题"))
    assert data["active"] is None


@pytest.mark.asyncio
async def test_pack_drops_inline_preview_and_lists_failed_contrast(monkeypatch: pytest.MonkeyPatch) -> None:
    contrast = [
        {
            "mode": "light",
            "foreground": "--fg",
            "background": "--surface",
            "ratio": 9.1,
            "minimum": 4.5,
            "passed": True,
        },
        {
            "mode": "dark",
            "foreground": "--on-accent",
            "background": "--wna-primary",
            "ratio": 3.2,
            "minimum": 4.5,
            "passed": False,
        },
    ]
    seen: dict[str, str] = {}

    async def theme_pack(self, source_dir: str, output_path: str):
        seen.update(source_dir=source_dir, output_path=output_path)
        return _inspect(True, contrast)

    monkeypatch.setattr(theme_tools, "RustSecurityProxy", _proxy(theme_pack=theme_pack))
    raw = await theme_tools.ThemePackTool()._arun("打包主题", "D:/work/theme", "D:/work/theme/warm.sdt")
    data = json.loads(raw)
    assert seen == {"source_dir": "D:/work/theme", "output_path": "D:/work/theme/warm.sdt"}
    assert "base64" not in raw
    assert data["ok"] is True and data["hasPreview"] is True
    assert [item["foreground"] for item in data["contrastFailed"]] == ["--on-accent"]
    assert data["contrastChecked"] == 2
    assert data["droppedTokens"]["count"] == 50 and len(data["droppedTokens"]["items"]) == 40
    assert THEME_OPEN_PREVIEW_TOOL_NAME in data["next"]


@pytest.mark.asyncio
async def test_pack_with_errors_asks_to_fix_first(monkeypatch: pytest.MonkeyPatch) -> None:
    async def theme_pack(self, source_dir: str, output_path: str):
        return _inspect(False, [], errors=[{"code": "THEME_MANIFEST_INVALID", "message": "缺 name"}])

    monkeypatch.setattr(theme_tools, "RustSecurityProxy", _proxy(theme_pack=theme_pack))
    data = json.loads(await theme_tools.ThemePackTool()._arun("打包主题", "D:/w", "D:/w/a.sdt"))
    assert data["ok"] is False
    assert data["next"].startswith("Fix every error")


@pytest.mark.asyncio
async def test_gateway_error_body_becomes_readable_error(monkeypatch: pytest.MonkeyPatch) -> None:
    request = httpx.Request("POST", "http://127.0.0.1/secure/theme/open_preview")
    response = httpx.Response(
        403, json={"code": "THEME_PATH_OUT_OF_SCOPE", "message": "受保护目录", "retryable": False}, request=request
    )

    async def theme_open_preview(self, path: str):
        raise httpx.HTTPStatusError("403", request=request, response=response)

    monkeypatch.setattr(theme_tools, "RustSecurityProxy", _proxy(theme_open_preview=theme_open_preview))
    with pytest.raises(theme_tools.ThemeToolError, match="THEME_PATH_OUT_OF_SCOPE: 受保护目录"):
        await theme_tools.ThemeOpenPreviewTool()._arun("预览主题", "C:/Windows/x.sdt")


@pytest.mark.asyncio
async def test_open_preview_reports_queued(monkeypatch: pytest.MonkeyPatch) -> None:
    async def theme_open_preview(self, path: str):
        return {"queued": True}

    monkeypatch.setattr(theme_tools, "RustSecurityProxy", _proxy(theme_open_preview=theme_open_preview))
    data = json.loads(await theme_tools.ThemeOpenPreviewTool()._arun("预览主题", "D:/w/a.sdt"))
    assert data["queued"] is True


def test_only_theme_pack_needs_confirmation_and_turn_wide_covers_it() -> None:
    assert requires_agent_safety_confirmation(THEME_PACK_TOOL_NAME, {}, True) is True
    assert requires_agent_safety_confirmation(THEME_PACK_TOOL_NAME, {}, False) is False
    assert requires_agent_safety_confirmation(THEME_INSPECT_CURRENT_TOOL_NAME, {}, True) is False
    assert requires_agent_safety_confirmation(THEME_OPEN_PREVIEW_TOOL_NAME, {}, True) is False
    assert allows_turn_wide(session_approval_key(THEME_PACK_TOOL_NAME)) is True


def test_theme_tools_are_agent_only_and_deferred() -> None:
    for name in THEME_TOOL_NAMES:
        assert name not in READONLY_TOOLS
        assert is_tool_allowed(name, MODE_AGENT)
        assert not is_tool_allowed(name, MODE_CHAT)
        # 不绑插件创作开关：关着也能用。
        assert is_tool_allowed(name, MODE_AGENT, plugin_studio_enabled=False)
        assert name in LOW_FREQUENCY_DEFERRED_TOOLS
