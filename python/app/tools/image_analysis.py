"""Image analysis tools — send images to a vision-capable model via the backend LLM proxy."""

from __future__ import annotations

import base64
import io
import json
import logging
import mimetypes
import os
from typing import Any

from app.agent.context.cache_boundary import (
    build_isolated_cache_decision,
    cache_decision_wire_fields,
)
from app.agent.context.tokens import context_tokens_from_usage, normalize_wire_usage
from app.agent.context.usage_log import CALL_KIND_VISION, record_call_usage
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_USAGE_UPDATE
from app.agent.model_slots import SLOT_VISION, VISION_ROUTED_MODEL_KEY, slot_model
from app.agent.slot_effort import VISION_SLOTS, effort_params, slot_effort
from app.api.agent.image_media_constants import UNSUPPORTED_IMAGE_REASON, VIEW_IMAGE_SVG_HINT
from app.api.agent.image_payload_blocks import is_model_image_media_type, is_svg_path, normalize_media_type

# 别名导入：本模块的工具函数带 `config: RunnableConfig` 参数（tool_node 注入），
# 与全局应用配置同名会互相遮蔽。命名与 `agent/nodes/tool_node.py` 保持一致。
from app.credentials import CredentialLeaseError, credential_provider, dab_context
from app.llm.cloud_http import cloud_client
from app.llm.core.routing import chat_post
from app.llm.proxy.cache_ttl import with_prompt_cache_ttl
from app.primitives.config import RunnableConfig
from app.primitives.messages import HumanMessage
from app.primitives.tools import tool
from app.runtime.context import current_thread_id
from app.tools.image_analysis_constants import (
    ANALYZE_IMAGE_USE_VIEW_IMAGE,
    ANALYZE_IMAGE_USE_VIEW_IMAGE_MESSAGE,
    MODEL_SUPPORTS_VISION_METADATA_KEY,
)
from app.tools.image_analysis_me import ME_NO_VISION_MODEL_MESSAGE, me_vision_unset

logger = logging.getLogger(__name__)

MAX_SINGLE_IMAGE_BYTES = 20 * 1024 * 1024  # 20 MB
MAX_BATCH_TOTAL_BYTES = 50 * 1024 * 1024  # 50 MB
MAX_BATCH_IMAGES = 5
#: 非白名单位图转码后的格式（PNG 无损，在 `MODEL_IMAGE_MEDIA_TYPES` 内）。
VISION_FALLBACK_MEDIA_TYPE = "image/png"
VISION_FALLBACK_PIL_FORMAT = "PNG"


def _image_to_data_url(raw: bytes, mime: str) -> str:
    encoded = base64.b64encode(raw).decode("ascii")
    return f"data:{mime};base64,{encoded}"


def _read_image_file(path: str) -> tuple[bytes, str] | str:
    """Read an image file and return (raw_bytes, mime) or an error string."""
    if not os.path.isfile(path):
        return f"Image not found: {path}"

    if is_svg_path(path):
        return f"{path}: {VIEW_IMAGE_SVG_HINT}"
    mime, _ = mimetypes.guess_type(path)
    if not mime or not mime.startswith("image/"):
        return f"File is not a recognized image type: {path}"

    try:
        with open(path, "rb") as f:
            raw = f.read()
    except Exception as e:
        return f"Error reading image: {e}"

    if len(raw) > MAX_SINGLE_IMAGE_BYTES:
        return f"Image too large (>{MAX_SINGLE_IMAGE_BYTES // (1024 * 1024)}MB): {path}"

    if is_model_image_media_type(mime):
        return raw, normalize_media_type(mime)
    converted = _convert_to_png(raw)
    if converted is None:
        return f"{path}: {UNSUPPORTED_IMAGE_REASON}"
    return converted, VISION_FALLBACK_MEDIA_TYPE


def _convert_to_png(raw: bytes) -> bytes | None:
    """非白名单位图（如 bmp）转 PNG 再发；无 PIL 或解码失败返回 None，由调用方拒绝。"""
    try:
        from PIL import Image

        out = io.BytesIO()
        Image.open(io.BytesIO(raw)).save(out, format=VISION_FALLBACK_PIL_FORMAT)
        return out.getvalue()
    except Exception:
        logger.debug("Vision image conversion failed", exc_info=True)
        return None


def usage_from_chat_response(result: dict[str, Any]) -> dict[str, Any] | None:
    """把 DAB `/llm/chat` 非流式响应里的 `usage`（及 `charge`）归一成 record_call_usage 形状。

    与主对话 stream / non-stream 路径共用 `normalize_wire_usage`：口径标记
    （``input_tokens_include_cache`` 等）与 ``charge.total_tokens`` 权威总量一并保留，
    vision 的 ``call_tokens`` 累计才不会和主对话用两套公式。全 0 / 缺失返回 None。
    """
    if not isinstance(result, dict):
        return None
    return normalize_wire_usage(
        result.get("usage"),
        charge=result.get("charge"),
        flags_source=result,
    )


async def _record_and_emit_vision_usage(usage: dict[str, int], model_key: str) -> None:
    """vision 调用的真实 usage：落 llm_call_usage 对照表 + 派发用量事件。

    事件只带 ``call_tokens``（本次调用消耗，供前端累计），**不带**
    ``context_tokens``——vision 调用是独立的一次性上下文，不占主对话窗口，
    不应推动用量环的占用读数。失败静默，绝不打断工具主流程。

    `model_key` 记实际发出的那个（设置页 vision 槽的取值，或缺省的路由别名），
    否则对照表里所有 vision 调用都归到 "vision" 一个桶，用户配了具体模型后无法
    按模型核对用量。
    """
    record_call_usage(
        thread_id=current_thread_id.get() or "",
        turn=0,
        model_key=model_key,
        usage=usage,
        call_kind=CALL_KIND_VISION,
    )
    call_tokens = context_tokens_from_usage(usage)
    if call_tokens <= 0:
        return
    await dispatch(CUSTOM_EVENT_USAGE_UPDATE, {"call_tokens": int(call_tokens), "model_key": model_key})


async def call_vision(
    content_blocks: list[dict[str, Any]],
    timeout: int = 120,
    *,
    model_key: str = VISION_ROUTED_MODEL_KEY,
) -> str:
    """Send content blocks (text + image_url) to the vision model.

    This is the shared entry point used by analyze_image, analyze_images,
    and pdf_tool's vision mode.

    `model_key` 缺省是后端的 vision 路由别名；调用方拿得到 `model_config` 时应传
    设置页 vision 槽的解析结果（见 `_resolve_vision_model`）。**不回落 agent 槽**
    ——agent 模型不一定支持视觉。
    """
    # 视觉分析是用户可见结果，凭据失败必须让用户看到，不能静默返回空。
    try:
        dab = await dab_context()
    except CredentialLeaseError as exc:
        return f"Vision model unavailable: {exc}"

    params = effort_params(slot_effort(model_key, VISION_SLOTS))
    decision = build_isolated_cache_decision(
        base_namespace=f"{current_thread_id.get() or 'conversation'}:vision",
        role="vision",
        system_content="",
        messages=[HumanMessage(content=content_blocks)],
        model_key=model_key,
        request_options=dict(params),
    )
    payload = {
        "model_key": model_key,
        "messages": [{"role": "user", "content": content_blocks}],
        "params": params,
        **cache_decision_wire_fields(decision, purpose="vision"),
    }
    payload["extra"] = with_prompt_cache_ttl(payload["extra"], model_key)

    try:
        async with cloud_client(timeout=timeout) as client:
            resp = await chat_post(client, dab, payload)
            credential_provider().raise_for_dab_status(resp, dab.lease.auth_context_id)
            result = resp.json()
    except Exception as e:
        return f"Vision model error: {e}"

    usage = usage_from_chat_response(result)
    if usage:
        await _record_and_emit_vision_usage(usage, model_key)

    choices = result.get("choices") or []
    if choices:
        return choices[0].get("message", {}).get("content", "(no response)")
    return str(result)


async def call_vision_batch(
    image_data_urls: list[str],
    question: str,
    timeout: int = 120,
    *,
    model_key: str = VISION_ROUTED_MODEL_KEY,
) -> str:
    """Send multiple images + a question to the vision model in one request."""
    content: list[dict[str, Any]] = [{"type": "text", "text": question}]
    for url in image_data_urls[:MAX_BATCH_IMAGES]:
        content.append({"type": "image_url", "image_url": {"url": url}})
    return await call_vision(content, timeout=timeout, model_key=model_key)


def _resolve_vision_model(config: RunnableConfig | None) -> str | None:
    """从 tool_node 注入的 metadata 里取设置页 vision 槽；缺省用后端路由别名。

    `config` 为 None 的场景：工具被直接调用（单测、或将来非图内调用方）。此时没有
    请求上下文可用，按缺省别名走，与本切片之前的行为一致。Me 形态槽没设时为 None（见 image_analysis_me）。
    """
    meta = (config or {}).get("metadata") or {}
    if me_vision_unset(meta):
        return None
    return slot_model(
        meta.get("model_config"),
        SLOT_VISION,
        fallback=VISION_ROUTED_MODEL_KEY,
    )


def _view_image_redirect(config: RunnableConfig | None) -> str | None:
    """本轮主模型支持多模态时返回改用 view_image 的错误结果，否则返回 None 照常执行。

    只放在 @tool 入口：`call_vision` 还服务于 PDF 视觉等内部路径，那些路径与主模型能力无关。
    字段缺失按不支持处理，保持守卫上线前的行为。
    """
    meta = (config or {}).get("metadata") or {}
    if meta.get(MODEL_SUPPORTS_VISION_METADATA_KEY) is not True:
        return None
    return json.dumps(
        {"error": {"code": ANALYZE_IMAGE_USE_VIEW_IMAGE, "message": ANALYZE_IMAGE_USE_VIEW_IMAGE_MESSAGE}},
        ensure_ascii=False,
    )


@tool
async def analyze_image(
    path: str,
    question: str = "Describe this image in detail.",
    config: RunnableConfig = None,  # type: ignore[assignment]  # LangChain runtime injection
) -> str:
    """Analyze an image file using a vision-capable model.

    Args:
        path: Absolute path to the image file.
        question: The question or instruction for the vision model.

    Returns:
        The vision model's answer, or an error message.

    Boundary: if the current model can see images itself, returns an error asking to use view_image instead.
    """
    redirect = _view_image_redirect(config)
    if redirect is not None:
        return redirect
    result = _read_image_file(path)
    if isinstance(result, str):
        return result
    raw, mime = result

    data_url = _image_to_data_url(raw, mime)
    content = [
        {"type": "text", "text": question},
        {"type": "image_url", "image_url": {"url": data_url}},
    ]
    model_key = _resolve_vision_model(config)
    if model_key is None:
        return ME_NO_VISION_MODEL_MESSAGE
    return await call_vision(content, model_key=model_key)


@tool
async def analyze_images(
    paths: list[str],
    question: str = "Describe these images in detail.",
    config: RunnableConfig = None,  # type: ignore[assignment]  # LangChain runtime injection
) -> str:
    """Analyze multiple image files (max 5) in a single vision model call.

    Args:
        paths: List of absolute paths to image files (max 5).
        question: The question or instruction for the vision model.

    Returns:
        The vision model's answer, or an error message.

    Boundary: max 5 images / 50MB in total; if the current model can see images itself,
    returns an error asking to use view_image instead.
    """
    redirect = _view_image_redirect(config)
    if redirect is not None:
        return redirect
    model_key = _resolve_vision_model(config)
    if model_key is None:
        return ME_NO_VISION_MODEL_MESSAGE
    if not paths:
        return "No image paths provided."
    if len(paths) > MAX_BATCH_IMAGES:
        return f"Too many images ({len(paths)}). Maximum is {MAX_BATCH_IMAGES} per call."

    data_urls: list[str] = []
    total_bytes = 0

    for p in paths:
        result = _read_image_file(p)
        if isinstance(result, str):
            return result
        raw, mime = result
        total_bytes += len(raw)
        if total_bytes > MAX_BATCH_TOTAL_BYTES:
            return f"Total image size exceeds {MAX_BATCH_TOTAL_BYTES // (1024 * 1024)}MB limit."
        data_urls.append(_image_to_data_url(raw, mime))

    return await call_vision_batch(data_urls, question, model_key=model_key)


ALL_IMAGE_TOOLS = [analyze_image, analyze_images]
