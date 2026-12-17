"""主题制作工具：读当前主题与白名单、打 `.sdt` 包并检查、让宿主弹导入预览。

三个工具都不改用户当前主题。Agent 不能导入、应用或退回主题：`theme_open_preview` 只让
宿主弹出导入确认弹窗，导入与应用由用户在弹窗里点，退回由用户在「设置 › 通用 › 主题」里点。
"""

from __future__ import annotations

import json
from typing import Any

import httpx
from pydantic import BaseModel, Field

from app.config import config
from app.primitives.tools import BaseTool
from app.security_proxy import RustSecurityProxy
from app.tools.theme_constants import (
    THEME_INSPECT_CURRENT_TOOL_NAME,
    THEME_OPEN_PREVIEW_TOOL_NAME,
    THEME_PACK_TOOL_NAME,
)

_ACTION_NAME_DESCRIPTION = (
    "Short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words."
)
_NO_APPLY_NOTE = (
    "The Agent cannot import, apply or revert a theme: the user does that in the host dialog "
    "and in Settings > General > Theme."
)
#: 报告里按数量截断的列表上限（丢弃项可能很多，模型只需要看到代表性的几条）。
_MAX_LISTED = 40


class ThemeToolError(RuntimeError):
    """网关返回的结构化主题错误（`{code, message, retryable}`）。"""


def _gateway_error(error: httpx.HTTPStatusError) -> ThemeToolError:
    try:
        body = error.response.json()
    except ValueError:
        body = None
    if isinstance(body, dict) and body.get("code"):
        retry = "（可重试）" if body.get("retryable") else ""
        return ThemeToolError(f"{body['code']}: {body.get('message', '')}{retry}")
    return ThemeToolError(f"HTTP {error.response.status_code}: {error.response.text[:300]}")


def _range_text(spec: dict[str, Any]) -> str:
    low, high = spec.get("min"), spec.get("max")
    if low is None or high is None:
        return ""
    unit = {"length": "px", "percent": "%"}.get(str(spec.get("kind")), "")
    return f" {low}..{high}{unit}"


def compact_token_specs(specs: list[dict[str, Any]]) -> dict[str, list[str]]:
    """白名单按分组压成一行一项：`--radius-md length 0..24px login`。"""
    grouped: dict[str, list[str]] = {}
    for spec in specs:
        login = " login" if spec.get("login") else ""
        line = f"{spec.get('name')} {spec.get('kind')}{_range_text(spec)}{login}"
        grouped.setdefault(str(spec.get("group") or "other"), []).append(line)
    return grouped


def summarize_current(view: dict[str, Any]) -> dict[str, Any]:
    theme = view.get("theme")
    summary: dict[str, Any] = {
        "active": None,
        "tokensVersion": view.get("tokensVersion"),
        "tokens": compact_token_specs(list(view.get("tokens") or [])),
        "note": "Tokens not set by the theme use the official defaults listed in the theme-creator skill.",
    }
    if isinstance(theme, dict):
        summary["active"] = {
            "themeId": theme.get("themeId"),
            "layoutApplied": theme.get("layoutApplied"),
            "manifest": theme.get("manifest"),
        }
    return summary


def _clip(items: list[Any]) -> dict[str, Any]:
    return {"count": len(items), "items": items[:_MAX_LISTED]}


def summarize_pack(result: dict[str, Any]) -> dict[str, Any]:
    """去掉内联预览图（base64），把对比度未达标项单列出来。"""
    inspect = dict(result.get("inspect") or {})
    report = dict(inspect.get("report") or {})
    contrast = list(report.get("contrast") or [])
    errors = list(inspect.get("errors") or [])
    return {
        "ok": bool(inspect.get("ok")),
        "path": result.get("path"),
        "bytes": result.get("bytes"),
        "name": inspect.get("name"),
        "base": inspect.get("base"),
        "version": inspect.get("version"),
        "authorThemeId": inspect.get("authorThemeId"),
        "hasLayout": inspect.get("hasLayout"),
        "hasPreview": inspect.get("preview") is not None,
        "errors": errors,
        "warnings": list(report.get("warnings") or []),
        "contrastFailed": [item for item in contrast if not item.get("passed")],
        "contrastChecked": len(contrast),
        "droppedTokens": _clip(list(report.get("droppedTokens") or [])),
        "droppedFiles": _clip(list(report.get("droppedFiles") or [])),
        "fonts": list(report.get("fonts") or []),
        "updateCandidates": list(inspect.get("updateCandidates") or []),
        "next": (
            "Fix every error and repack; low contrast is only flagged but should be fixed too. "
            f"When ok, call {THEME_OPEN_PREVIEW_TOOL_NAME} with this path."
            if errors or not inspect.get("ok")
            else f"Call {THEME_OPEN_PREVIEW_TOOL_NAME} with this path so the user can preview and import it."
        ),
    }


class ThemeInspectCurrentInput(BaseModel):
    action_name: str = Field(description=_ACTION_NAME_DESCRIPTION)


class ThemePackInput(BaseModel):
    action_name: str = Field(description=_ACTION_NAME_DESCRIPTION)
    source_dir: str = Field(
        description="Absolute theme source directory containing manifest.json (plus optional icon.png, "
        "preview.png and assets/{images,icons,fonts,media}/).",
    )
    output_path: str = Field(description="Absolute destination file path ending in .sdt.")


class ThemeOpenPreviewInput(BaseModel):
    action_name: str = Field(description=_ACTION_NAME_DESCRIPTION)
    path: str = Field(description="Absolute path of an existing .sdt file, usually the path theme_pack returned.")


class ThemeInspectCurrentTool(BaseTool):
    name: str = THEME_INSPECT_CURRENT_TOOL_NAME
    description: str = (
        "Read the user's active StablEdge theme (its manifest; null when the official theme is active) and "
        "the token whitelist with kind, range and whether the login page may use it. Read-only. " + _NO_APPLY_NOTE
    )
    args_schema: type[BaseModel] = ThemeInspectCurrentInput

    def _run(self, action_name: str) -> str:
        return f"Error: {THEME_INSPECT_CURRENT_TOOL_NAME} requires asynchronous execution."

    async def _arun(self, action_name: str) -> str:
        del action_name
        proxy = RustSecurityProxy(config.rust_security_url)
        try:
            view = await proxy.theme_current()
        except httpx.HTTPStatusError as error:
            raise _gateway_error(error) from error
        return json.dumps(summarize_current(view), ensure_ascii=False)


class ThemePackTool(BaseTool):
    name: str = THEME_PACK_TOOL_NAME
    description: str = (
        "Pack a theme source directory into a .sdt file and check it with the same rules as import "
        "(manifest schema, token whitelist and ranges, assets, contrast). Writes only the package; "
        "it does not import or apply anything. Returns ok, errors, warnings, failed contrast pairs and "
        "dropped tokens/files. " + _NO_APPLY_NOTE
    )
    args_schema: type[BaseModel] = ThemePackInput

    def _run(self, action_name: str, source_dir: str, output_path: str) -> str:
        return f"Error: {THEME_PACK_TOOL_NAME} requires asynchronous execution."

    async def _arun(self, action_name: str, source_dir: str, output_path: str) -> str:
        del action_name
        proxy = RustSecurityProxy(config.rust_security_url)
        try:
            result = await proxy.theme_pack(source_dir, output_path)
        except httpx.HTTPStatusError as error:
            raise _gateway_error(error) from error
        return json.dumps(summarize_pack(result), ensure_ascii=False)


class ThemeOpenPreviewTool(BaseTool):
    name: str = THEME_OPEN_PREVIEW_TOOL_NAME
    description: str = (
        "Ask the host to open its theme import dialog for a .sdt file so the user can preview it in light "
        "and dark mode. Returns as soon as the dialog is queued; it does not wait for the user. "
        "Never claim the theme was imported or applied. " + _NO_APPLY_NOTE
    )
    args_schema: type[BaseModel] = ThemeOpenPreviewInput

    def _run(self, action_name: str, path: str) -> str:
        return f"Error: {THEME_OPEN_PREVIEW_TOOL_NAME} requires asynchronous execution."

    async def _arun(self, action_name: str, path: str) -> str:
        del action_name
        proxy = RustSecurityProxy(config.rust_security_url)
        try:
            result = await proxy.theme_open_preview(path)
        except httpx.HTTPStatusError as error:
            raise _gateway_error(error) from error
        queued = bool(result.get("queued"))
        return json.dumps(
            {
                "queued": queued,
                "note": "The import dialog is shown to the user. Ask them to preview and click import / apply "
                "themselves if they like it.",
            },
            ensure_ascii=False,
        )


ALL_THEME_TOOLS = [ThemeInspectCurrentTool(), ThemePackTool(), ThemeOpenPreviewTool()]
