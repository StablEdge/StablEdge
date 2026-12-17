"""多模态 loop 的原生图片块注入服务（单一实现）。

三条路径都汇到这里，按输入顺序校验、压缩并生成多个 ``type: image`` 块：

- ``take_screenshot``（多屏返回多张）、``browser(action="screenshot")`` 与
  ``creative_image``（生图结果）：工具执行层拿到返回文本里的路径后**自动**注入，
  模型不必再追加第二次调用；
- ``view_image(paths=[...])``：模型明确想查看工作区已有图片时的公开入口；
- MCP 工具结果的图片先由 :mod:`image_injection_mcp` 落盘并提供提取器；其它产图工具在 :data:`_PATH_EXTRACTORS` 登记。

预算复用 :mod:`app.api.agent.image_payload_store`：单图 ``IMAGE_MAX_B64_BYTES``、整批
``TOTAL_IMAGE_BUDGET``，再加张数上限 ``MAX_IMAGES_PER_INJECTION``。任一图片失败
只影响它自己：成功的仍注入，失败的在文字说明里逐项列出，不会整批静默丢失；一张都没成功也发文字说明。

闸门：只有 ``state["model_supports_vision"]`` 为真时 tool_node 才会调用本服务；
非多模态模型的截图结果保持纯文本，继续走 ``analyze_image`` / ``analyze_images``。
"""

from __future__ import annotations

import logging
import mimetypes
import os
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from app.agent.model_slots import SLOT_AGENT
from app.agent.services.image_injection_constants import (
    FAILURE_TEXT,
    INJECTED_HEADING,
    META_PATHS_KEY,
    META_TEXT_KEY,
    NONE_INJECTED_HEADING,
    STATUS_BATCH_BUDGET,
    STATUS_INJECTED,
    STATUS_LIMIT,
    STATUS_OVER_BUDGET,
    STATUS_UNSUPPORTED_FORMAT,
)
from app.agent.services.image_injection_mcp import mcp_image_extractor, mcp_image_note
from app.agent.services.image_injection_precheck import precheck_status
from app.api.agent.contracts import ImageAttachment
from app.api.agent.image_payload_blocks import image_block_from_data_url
from app.api.agent.image_payload_store import TOTAL_IMAGE_BUDGET, resolve_image_data_url
from app.primitives.messages import HumanMessage
from app.runtime.context import current_thread_id
from app.tools.creative_image_constants import CREATIVE_IMAGE_TOOL_NAME
from app.tools.view_image_constants import (
    AUTO_IMAGE_INJECTION_KEY,
    IMAGE_FILE_EXTENSIONS,
    MAX_IMAGES_PER_INJECTION,
    VIEW_IMAGE_TOOL_NAME,
)

logger = logging.getLogger(__name__)

SCREENSHOT_TOOL_NAME = "take_screenshot"
BROWSER_TOOL_NAME = "browser"

# 截图工具返回文本里的路径行（见 screenshot_tool / browser_tool 的输出格式）。
_PATH_LINE_RE = re.compile(r"^路径:\s*(?P<path>.+?)\s*$", re.MULTILINE)


@dataclass(slots=True)
class ImageInjectionItem:
    """单张图片的处理结果（按输入顺序）。"""

    path: str
    status: str
    block: dict[str, Any] | None = None

    @property
    def ok(self) -> bool:
        return self.status == STATUS_INJECTED


@dataclass(slots=True)
class ImageInjectionResult:
    items: list[ImageInjectionItem] = field(default_factory=list)

    @property
    def injected(self) -> list[ImageInjectionItem]:
        return [item for item in self.items if item.ok]

    @property
    def failed(self) -> list[ImageInjectionItem]:
        return [item for item in self.items if not item.ok]


def is_image_path(path: str) -> bool:
    return os.path.splitext(path)[1].lower() in IMAGE_FILE_EXTENSIONS


def guess_image_mime(path: str) -> str:
    mime, _ = mimetypes.guess_type(path)
    return mime or "image/png"


def _dedupe_keep_order(paths: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for raw in paths:
        p = str(raw or "").strip()
        if not p:
            continue
        key = os.path.normcase(os.path.abspath(p))
        if key in seen:
            continue
        seen.add(key)
        out.append(p)
    return out


def inject_images(
    paths: list[str],
    *,
    thread_id: str = "",
    stream_id: str = "",
    model_key: str = "",
) -> ImageInjectionResult:
    """按顺序把一批图片路径解析为原生图片块，返回逐项结果。

    - 超过 ``MAX_IMAGES_PER_INJECTION`` 的尾部项直接标记 ``count_limit``；
    - 不存在 / 根外 / SVG / 非图片先由 ``precheck_status`` 挡下，不读图；
    - 单图走 ``resolve_image_data_url``（缓存 / 压缩 / 单图预算 / 对照组落库）；
    - 整批 base64 总量超过 ``TOTAL_IMAGE_BUDGET`` 时，后续项标记 ``batch_budget_exhausted``。
    """
    result = ImageInjectionResult()
    used_budget = 0
    for index, path in enumerate(_dedupe_keep_order(paths)):
        if index >= MAX_IMAGES_PER_INJECTION:
            result.items.append(ImageInjectionItem(path, STATUS_LIMIT))
            continue
        rejected = precheck_status(path)
        if rejected is not None:
            result.items.append(ImageInjectionItem(path, rejected))
            continue
        if used_budget >= TOTAL_IMAGE_BUDGET:
            result.items.append(ImageInjectionItem(path, STATUS_BATCH_BUDGET))
            continue
        att = ImageAttachment(path=path, name=os.path.basename(path), mime_type=guess_image_mime(path))
        data_url = resolve_image_data_url(att, thread_id=thread_id, stream_id=stream_id, model_key=model_key)
        block = image_block_from_data_url(data_url) if data_url else None
        if not data_url or block is None:  # 非白名单编码（如无 PIL 的 bmp）不产出 image block
            status = STATUS_UNSUPPORTED_FORMAT if data_url else STATUS_OVER_BUDGET
            result.items.append(ImageInjectionItem(path, status))
            continue
        if used_budget + len(data_url) > TOTAL_IMAGE_BUDGET:
            result.items.append(ImageInjectionItem(path, STATUS_BATCH_BUDGET))
            continue
        used_budget += len(data_url)
        result.items.append(ImageInjectionItem(path, STATUS_INJECTED, block))
    return result


def describe_failure(status: str) -> str:
    return FAILURE_TEXT.get(status, status)


def build_injection_message(
    result: ImageInjectionResult, *, source: str, notes: Mapping[str, str] | None = None
) -> HumanMessage | None:
    """把注入结果装成一条 HumanMessage：文字索引 + 原生图片块（顺序一致）。

    一张都没成功时只发文字说明（逐项列原因），不静默跳过；结果为空才返回 None。
    """
    injected, failed = result.injected, result.failed
    if not injected and not failed:
        return None
    lines = [(INJECTED_HEADING if injected else NONE_INJECTED_HEADING).format(count=len(injected), source=source)]
    for index, item in enumerate(injected, start=1):
        lines.append(f"{index}. {(notes or {}).get(item.path, '')}{item.path}")
    if failed:
        lines.append("未能附上：")
        for item in failed:
            lines.append(f"- {item.path}：{describe_failure(item.status)}")
    content: list[dict[str, Any]] = [{"type": "text", "text": "\n".join(lines)}]
    content.extend(item.block for item in injected if item.block is not None)
    return HumanMessage(content=content, additional_kwargs={AUTO_IMAGE_INJECTION_KEY: True})


# ---------------------------------------------------------------------------
# 工具结果 → 待注入路径
# ---------------------------------------------------------------------------


def _paths_from_output_text(tool_result: Mapping[str, Any]) -> list[str]:
    return [m.group("path") for m in _PATH_LINE_RE.finditer(str(tool_result.get("output") or ""))]


def _paths_from_browser(tool_result: Mapping[str, Any]) -> list[str]:
    tool_input = tool_result.get("tool_input") or {}
    if not isinstance(tool_input, Mapping) or tool_input.get("action") != "screenshot":
        return []
    return _paths_from_output_text(tool_result)


def _paths_from_view_image(tool_result: Mapping[str, Any]) -> list[str]:
    tool_input = tool_result.get("tool_input") or {}
    paths = tool_input.get("paths") if isinstance(tool_input, Mapping) else None
    if isinstance(paths, str):
        return [paths]
    if not isinstance(paths, list):
        return []
    return [str(p) for p in paths if isinstance(p, str | os.PathLike)]


_PATH_EXTRACTORS: dict[str, Callable[[Mapping[str, Any]], list[str]]] = {
    SCREENSHOT_TOOL_NAME: _paths_from_output_text,
    BROWSER_TOOL_NAME: _paths_from_browser,
    VIEW_IMAGE_TOOL_NAME: _paths_from_view_image,
    CREATIVE_IMAGE_TOOL_NAME: _paths_from_output_text,
}


def extract_injectable_image_paths(tool_result: Mapping[str, Any]) -> list[str]:
    """从一条成功的 ToolResult 里取出应注入的图片路径（不产图的工具返回空）。"""
    if not tool_result.get("success", False):
        return []
    extractor = _PATH_EXTRACTORS.get(str(tool_result.get("tool_name") or "")) or mcp_image_extractor(tool_result)
    return extractor(tool_result) if extractor else []


@dataclass(slots=True)
class ToolImageInjection:
    """一批工具结果的附图决定：``message`` 为 None 表示没附（非多模态模型 / 异常）；全部失败是纯文字说明。"""

    message: HumanMessage | None
    #: 实际附上的图片路径，与 ``message`` 里图片块同序；下一轮回放按它取缓存。
    paths: list[str] = field(default_factory=list)
    #: 本批第一个产图调用；附图决定随它的结果段落库。
    call_id: str = ""

    def meta(self) -> dict[str, Any]:
        """落库的附图决定：文字索引原文 + 路径；都为空表示当时没附图，回放照做。"""
        first = self.message.content[0] if self.message is not None and self.message.content else None
        text = first.get("text", "") if isinstance(first, dict) else ""
        return {META_TEXT_KEY: text, META_PATHS_KEY: list(self.paths)}


def build_tool_image_injection(
    state: Mapping[str, Any],
    tool_results: list[Mapping[str, Any]],
    *,
    stream_id: str = "",
) -> HumanMessage | None:
    """tool_node 收口：本轮全部工具结果 → 至多一条附图 HumanMessage。"""
    outcome = tool_image_injection(state, tool_results, stream_id=stream_id)
    return outcome.message if outcome is not None else None


def tool_image_injection(
    state: Mapping[str, Any],
    tool_results: list[Mapping[str, Any]],
    *,
    stream_id: str = "",
) -> ToolImageInjection | None:
    """本批没有产图工具时返回 None；否则返回附图决定（含没附的情形，供回放照做）。

    仅 ``state["model_supports_vision"]`` 为真时才附图；任何异常都吞掉并记日志，
    保证文本工具结果照常回到模型（软跳过）。
    """
    paths: list[str] = []
    sources: list[str] = []
    call_ids: list[str] = []
    for tr in tool_results:
        found = extract_injectable_image_paths(tr)
        if found:
            paths.extend(found)
            sources.append(str(tr.get("tool_name") or ""))
            call_ids.append(str(tr.get("tool_call_id") or ""))
    if not paths:
        return None
    if not state.get("model_supports_vision"):
        return ToolImageInjection(None, call_id=call_ids[0])
    try:
        model_key = str((state.get("model_config") or {}).get(SLOT_AGENT) or "")
        result = inject_images(
            paths,
            thread_id=current_thread_id.get() or "",
            stream_id=stream_id,
            model_key=model_key,
        )
    except Exception:
        logger.warning("Tool image injection failed; keeping text tool results only", exc_info=True)
        return ToolImageInjection(None, call_id=call_ids[0])
    if result.failed:
        logger.info(
            "Tool image injection: %d injected, %d skipped (%s)",
            len(result.injected),
            len(result.failed),
            ", ".join(f"{item.path}={item.status}" for item in result.failed),
        )
    source = "工具 " + " / ".join(dict.fromkeys(sources)) + " 的结果"
    notes = {path: mcp_image_note(tr) for tr in tool_results for path in extract_injectable_image_paths(tr)}
    message = build_injection_message(result, source=source, notes=notes)
    injected = [item.path for item in result.injected] if message is not None else []
    return ToolImageInjection(message, injected, call_ids[0])


__all__ = [
    "ImageInjectionItem",
    "ImageInjectionResult",
    "ToolImageInjection",
    "build_injection_message",
    "build_tool_image_injection",
    "describe_failure",
    "extract_injectable_image_paths",
    "guess_image_mime",
    "inject_images",
    "is_image_path",
    "tool_image_injection",
]
