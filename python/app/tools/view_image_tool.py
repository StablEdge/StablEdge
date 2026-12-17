"""`view_image` — 让多模态模型直接查看工作区里已有的图片。

它**不调用** vision LLM：只做路径校验并返回文字清单，真正的图片块由
`tool_node` 在本条 ToolMessage 之后通过 `image_injection` 服务紧接着注入为
原生 `type: image` 块（与用户附件、截图自动注入同一条路径）。模型不必结束回合等图。

根外路径（不在工作区 / 对话目录 / 工作树）在这里就拒：注入阶段的路径守卫一定会拒，
再回「已请求查看」会让模型空等。

只绑定给 `supports_multimodal=true` 的 agent 模型（见 `mode_policy.filter_tools_by_vision`）；
非多模态模型继续使用 `analyze_image` / `analyze_images`。
"""

from __future__ import annotations

import os

from app.agent.services.image_injection import is_image_path
from app.api.agent.image_media_constants import VIEW_IMAGE_SVG_HINT
from app.api.agent.image_path_guard import image_path_in_scope
from app.api.agent.image_payload_blocks import is_svg_path
from app.primitives.tools import tool
from app.tools.view_image_constants import (
    IMAGE_FILE_EXTENSIONS,
    MAX_IMAGES_PER_INJECTION,
    VIEW_IMAGE_ACCEPTED_PREFIX,
    VIEW_IMAGE_OUTSIDE_SCOPE_HINT,
)


@tool
async def view_image(paths: list[str]) -> str:
    """View one or more existing images in the workspace (png/jpg/jpeg/gif/webp/bmp). SVG is text; read it with text_file.

    The images are attached automatically right after this tool result, so you can look at, compare or read
    them page by page without other tools. Keep working; do not end your turn to wait for them.
    Only images inside the workspace or the conversation folder can be viewed; copy other files into the
    workspace first. Use it only for image files that **already exist**: images the user attached this turn
    and screenshots from take_screenshot / browser are visible automatically, so do not call
    this tool for them; do not view images again that are already in recent context.

    Args:
        paths: list of absolute image file paths, 1 to 8, in the order you want to view them.
    """
    if isinstance(paths, str):
        paths = [paths]
    cleaned = [str(p).strip() for p in (paths or []) if str(p or "").strip()]
    if not cleaned:
        return "Error: view_image 需要至少一个图片路径（paths=[...]）。"

    accepted: list[str] = []
    rejected: list[str] = []
    for path in cleaned:
        if len(accepted) >= MAX_IMAGES_PER_INJECTION:
            rejected.append(f"{path}：超过单次 {MAX_IMAGES_PER_INJECTION} 张上限")
            continue
        if not os.path.isfile(path):
            rejected.append(f"{path}：文件不存在或不可读")
            continue
        if not image_path_in_scope(path):
            rejected.append(f"{path}：{VIEW_IMAGE_OUTSIDE_SCOPE_HINT}")
            continue
        if is_svg_path(path):
            rejected.append(f"{path}：{VIEW_IMAGE_SVG_HINT}")
            continue
        if not is_image_path(path):
            rejected.append(f"{path}：不是受支持的图片格式（{', '.join(sorted(IMAGE_FILE_EXTENSIONS))}）")
            continue
        accepted.append(path)

    lines: list[str] = []
    if accepted:
        lines.append(
            f"{VIEW_IMAGE_ACCEPTED_PREFIX}{len(accepted)} 张图片，会在本次工具结果之后自动按以下顺序附上，"
            "继续工作即可，不要结束回合等待："
        )
        for index, path in enumerate(accepted, start=1):
            try:
                size = os.path.getsize(path)
            except OSError:
                size = 0
            lines.append(f"{index}. {path} ({size} bytes)")
    else:
        lines.append("Error: 没有任何可查看的图片。")
    if rejected:
        lines.append("未通过校验：")
        lines.extend(f"- {item}" for item in rejected)
    return "\n".join(lines)


ALL_VIEW_IMAGE_TOOLS = [view_image]
