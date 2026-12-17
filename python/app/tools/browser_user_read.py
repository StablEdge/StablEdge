"""browser 工具 ``target="user"`` 读结果（text / screenshot）给模型的文案。

工作区形态读的是编辑区内嵌浏览器标签；岛形态读的是用户自己的系统浏览器窗口（宿主返回
``surface="system_browser"`` 和产品名 ``browser``）。从 browser_tool 拆出（行数基线）。

只有岛形态的结果头带「（Microsoft Edge 窗口）」这类后缀。没有后缀就是 StablEdge 内嵌网页标签，
不能对用户说成「你的 Edge」或「你的浏览器」；给模型的口径写在 browser_description.py 的
``_USER_TARGET``。
"""

from __future__ import annotations

from typing import Any


def surface_note(result: dict[str, Any]) -> str:
    """`target="user"` 结果里的表面说明：岛形态下读到的是用户自己的系统浏览器。

    工作区形态返回空串：读到的是 StablEdge 内嵌标签，不是用户的 Edge。
    """
    if result.get("surface") != "system_browser":
        return ""
    browser = result.get("browser") or "系统浏览器"
    return f"（{browser} 窗口）"


def render_user_page(result: dict[str, Any], text: str) -> str:
    title = result.get("title") or "(无标题)"
    url = result.get("url") or ""
    return f"【用户当前页面（只读）{surface_note(result)}】{title}\n{url}\n\n{text}"


__all__ = ["render_user_page", "surface_note"]
