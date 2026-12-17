"""Paid image generation/editing through the authenticated DAB proxy."""

from __future__ import annotations

import asyncio
import json
import re
from typing import Any
from urllib.parse import quote
from uuid import NAMESPACE_URL, uuid5

import httpx

from app.credentials import CredentialLeaseError
from app.flavor import is_me_build
from app.primitives.tools import tool
from app.runtime.context import (
    current_thread_id,
    current_tool_call_id,
)
from app.tools.creative_image_constants import (
    CREATIVE_IMAGE_TOOL_NAME,
    MAX_IMAGE_COUNT_ME,
    MAX_IMAGE_COUNT_TEAM,
)
from app.tools.creative_image_http import (
    _dab_request,
    _poll_task,
    _task_failure_message,
    _upload_references,
)
from app.tools.creative_image_modes import (
    CreativeImageError,
    _align_n_with_mode,
    _group_prompt,
    _mode_values,
    _model_entries,
    _normalize_mode,
    _public_capability,
    _resolve_output_options,
)
from app.tools.creative_image_output import save_results as _save_results


@tool
async def list_image_model_capabilities() -> str:
    """List the public display names, capability summaries and prices of image models; call this to pick a model before generating images."""

    try:
        body = await _dab_request("GET", "/capabilities", timeout=30)
        return json.dumps(
            {"models": [_public_capability(item, include_detail=False) for item in _model_entries(body)]},
            ensure_ascii=False,
        )
    except (CreativeImageError, CredentialLeaseError, httpx.HTTPError) as exc:
        return f"Error: 获取图片模型列表失败: {exc}"


@tool
async def get_image_model_capability_detail(model: str) -> str:
    """Read an image model's full capabilities and notes. model must be a public display name returned by the list tool."""

    requested = model.strip()
    if not requested or requested.lower() == "auto":
        return "Error: 必须明确指定图片模型展示名，禁止使用 auto。"
    try:
        body = await _dab_request(
            "GET",
            f"/capabilities/{quote(requested, safe='')}",
            timeout=30,
        )
        return json.dumps(
            _public_capability(body, include_detail=True),
            ensure_ascii=False,
        )
    except (CreativeImageError, CredentialLeaseError, httpx.HTTPError) as exc:
        return f"Error: 获取图片模型详情失败: {exc}"


async def _resolve_model(
    requested_model: str,
) -> tuple[str, str, dict[str, Any]]:
    requested = requested_model.strip()
    if not requested or requested.lower() == "auto":
        raise CreativeImageError("必须明确指定图片模型展示名，禁止使用 auto")

    capabilities = await _dab_request("GET", "/capabilities", timeout=30)
    public_models = _model_entries(capabilities)
    selected = next(
        (
            item
            for item in public_models
            if requested.casefold()
            in {
                str(item.get("model_id") or "").casefold(),
                str(item.get("display_name") or "").casefold(),
            }
        ),
        None,
    )
    if selected is None:
        available = [str(item.get("model_id") or item.get("display_name") or "") for item in public_models]
        names = "、".join(name for name in available if name)
        raise CreativeImageError(f"图片模型不可用: {requested}；可用模型: {names}")

    display_name = str(selected.get("model_id") or selected.get("display_name") or requested)
    detail = await _dab_request(
        "GET",
        f"/capabilities/{quote(display_name, safe='')}",
        timeout=30,
    )
    catalog = await _dab_request("GET", "/models", timeout=30)
    provider_model = str(detail.get("provider_model") or selected.get("provider_model") or "")
    callable_model = next(
        (
            item
            for item in _model_entries(catalog)
            # Me 的组件里能力的 model_id 就是可调用的 model，直接对上。
            if str(item.get("model") or "") in {provider_model, display_name}
            or str(item.get("display_name") or "").casefold() == display_name.casefold()
        ),
        None,
    )
    if callable_model is None:
        raise CreativeImageError(f"图片模型当前不可调用: {display_name}")
    slug = str(callable_model.get("model") or "")
    if not slug:
        raise CreativeImageError(f"图片模型缺少调用标识: {display_name}")
    return slug, display_name, detail


def _idempotency_key() -> str:
    thread_id = current_thread_id.get() or "no-thread"
    tool_call_id = current_tool_call_id.get() or "no-tool-call"
    return f"desktop-image-{uuid5(NAMESPACE_URL, f'{thread_id}:{tool_call_id}').hex}"


def _conversation_uuid() -> str | None:
    value = (current_thread_id.get() or "").strip().replace("-", "")
    return value if len(value) == 32 and re.fullmatch(r"[0-9a-fA-F]{32}", value) else None


def _result_urls(task: dict[str, Any]) -> list[str]:
    result = task.get("result")
    images = result.get("images") if isinstance(result, dict) else None
    if not isinstance(images, list):
        return []
    return [
        str(item.get("url"))
        for item in images
        if isinstance(item, dict) and isinstance(item.get("url"), str) and item.get("url")
    ]


@tool
async def creative_image(
    prompt: str,
    action_name: str,
    model: str,
    count: int = 1,
    reference_paths: list[str] | None = None,
    aspect_ratio: str = "auto",
    size: str = "",
    quality: str = "none",
    mode: str = "auto",
    background: str = "auto",
    output_format: str = "auto",
) -> str:
    """Generate or edit images. This is a paid tool; call it only when the user explicitly asks to generate or edit images.

    Before calling, pick a public model with list_image_model_capabilities, then read its full
    constraints and notes with get_image_model_capability_detail. model must be the public
    display name, not an underlying identifier such as provider_model.

    Without reference_paths it generates from the prompt; with one or more local reference images
    it runs image-to-image / image editing. count=1 makes one image; count>1 makes several at once.
    Images are saved under generated-images/ in this conversation's working directory (the project, or the
    global directory for global chats) and the absolute paths are returned; to show them as core deliverables,
    register each path with artifact_report.

    Args:
        prompt: generation or editing instruction, at most 4000 characters.
        action_name: short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words.
        model: public display name from the image capability list; auto and underlying model IDs are forbidden.
        count: number of images, at least 1; at most 15 (10 in StablEdge Me), the tool says so when exceeded.
        reference_paths: optional local reference image paths, at most 14; non-empty means image-to-image.
        aspect_ratio: aspect ratio, e.g. auto, 1:1, 16:9.
        size: size tier or pixel size the model supports; empty uses the model default.
        quality: none, low, medium or high.
        mode: model-specific mode; auto picks from the number of reference images and outputs.
        background: auto, transparent or opaque; use transparent only when explicitly requested.
        output_format: auto, png, webp or jpeg; a transparent background selects png automatically.
    """
    references = [path.strip() for path in (reference_paths or []) if path.strip()]
    if not prompt.strip():
        return "Error: 生图提示词不能为空。"
    if len(prompt) > 4000:
        return "Error: 生图提示词不能超过 4000 字符。"
    max_count = MAX_IMAGE_COUNT_ME if is_me_build() else MAX_IMAGE_COUNT_TEAM
    if count < 1 or count > max_count:
        return f"Error: count 必须在 1 到 {max_count} 之间。"

    task_id = ""
    display_name = model.strip()
    resolved_mode = ""
    resolved_count = count
    try:
        resolved_model, display_name, capability = await _resolve_model(model)
        resolved_mode = _normalize_mode(
            mode,
            allowed=_mode_values(capability),
            image_ref_count=len(references),
            requested_n=count,
        )
        resolved_count = _align_n_with_mode(resolved_mode, count)
        resolved_background, resolved_output_format = _resolve_output_options(
            capability,
            background=background,
            output_format=output_format,
        )
        image_urls = await _upload_references(references)
        payload: dict[str, object] = {
            "model": resolved_model,
            "prompt": _group_prompt(prompt, resolved_mode, resolved_count),
            "image_urls": image_urls,
            "aspect_ratio": aspect_ratio,
            "size": size,
            "quality": quality,
            "background": resolved_background,
            "output_format": resolved_output_format,
            "mode": resolved_mode,
            "n": resolved_count,
        }
        conversation_uuid = _conversation_uuid()
        if conversation_uuid:
            payload["conversation_uuid"] = conversation_uuid
        submitted = await _dab_request(
            "POST",
            "/edits" if image_urls else "/generations",
            json=payload,
            idempotency_key=_idempotency_key(),
        )
        task_id = str(submitted.get("task_id") or "")
        if not task_id:
            raise CreativeImageError("DAB 未返回生图任务 ID")
        task = await _poll_task(task_id)
        status = str(task.get("status") or "")
        if status != "succeeded":
            raise CreativeImageError(_task_failure_message(task))
        urls = _result_urls(task)
        if not urls:
            raise CreativeImageError("生图任务成功但没有返回图片")
        paths = await _save_results(task_id, urls)
    except asyncio.CancelledError:
        if task_id:
            try:
                await asyncio.shield(_dab_request("POST", f"/tasks/{quote(task_id, safe='')}/cancel"))
            except Exception:
                pass
        raise
    except (CreativeImageError, CredentialLeaseError, httpx.HTTPError, OSError) as exc:
        return f"Error: 生图失败: {exc}"

    lines = [
        f"生图完成，共 {len(paths)} 张。",
        f"模型: {display_name}",
        f"模式: {resolved_mode}",
        f"背景: {resolved_background}",
        f"格式: {resolved_output_format}",
        f"任务 ID: {task_id}",
    ]
    for path in paths:
        lines.append(f"路径: {path}")
    lines.append("如需作为核心交付物展示，请分别调用 artifact_report 登记以上路径。")
    return "\n".join(lines)


ALL_CREATIVE_IMAGE_TOOLS = [
    list_image_model_capabilities,
    get_image_model_capability_detail,
    creative_image,
]


__all__ = [
    "ALL_CREATIVE_IMAGE_TOOLS",
    "CREATIVE_IMAGE_TOOL_NAME",
    "CreativeImageError",
    "creative_image",
    "get_image_model_capability_detail",
    "list_image_model_capabilities",
]
