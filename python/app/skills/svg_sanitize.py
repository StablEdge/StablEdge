"""技能图标 SVG 净化：白名单元素 + 白名单外属性剔除，拒绝 DTD / 实体。

图标来自第三方技能目录，属于不可信输入。前端虽然只用 ``<img>`` 渲染（浏览器在
图片上下文里不执行脚本），这里仍在出口做一次净化，避免数据 URI 被其它消费方以
内联方式插进 DOM 时执行脚本或外链资源。

规则：
- 含 ``<!DOCTYPE`` / ``<!ENTITY`` 的直接拒绝（防实体膨胀与外部实体）；
- 只保留绘图相关元素，其余元素（``script``、``foreignObject``、``style``、
  ``iframe``、``image`` 等）连同子树删除；
- 删除所有 ``on*`` 事件属性；``href`` 只允许文档内锚点 ``#id``；
- 任何属性值里出现 ``javascript:`` / ``data:`` / 非锚点 ``url(...)`` 的，删掉该属性。
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET  # noqa: S405 - 先拒绝 DTD/实体，再解析

_SVG_NS = "http://www.w3.org/2000/svg"
_XLINK_NS = "http://www.w3.org/1999/xlink"
ET.register_namespace("", _SVG_NS)
ET.register_namespace("xlink", _XLINK_NS)

_ROOT_TAG = "svg"
_FORBIDDEN_MARKUP_RE = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)", re.IGNORECASE)
_ALLOWED_TAGS = frozenset(
    {
        "svg",
        "g",
        "path",
        "circle",
        "ellipse",
        "rect",
        "line",
        "polyline",
        "polygon",
        "defs",
        "lineargradient",
        "radialgradient",
        "stop",
        "clippath",
        "mask",
        "symbol",
        "use",
        "title",
        "desc",
        "text",
        "tspan",
    }
)
_EVENT_ATTR_PREFIX = "on"
_HREF_ATTR = "href"
_LOCAL_ANCHOR_PREFIX = "#"
_DANGEROUS_VALUE_RE = re.compile(r"javascript:|vbscript:|data:|url\(\s*['\"]?\s*(?!#)", re.IGNORECASE)


class SvgRejectedError(ValueError):
    """SVG 无法安全净化（非法 XML、带 DTD、根元素不是 svg）。"""


def _local_name(name: str) -> str:
    return name.rsplit("}", 1)[-1].lower()


def _attr_allowed(name: str, value: str) -> bool:
    local = _local_name(name)
    if local.startswith(_EVENT_ATTR_PREFIX):
        return False
    if local == _HREF_ATTR:
        return value.strip().startswith(_LOCAL_ANCHOR_PREFIX)
    return _DANGEROUS_VALUE_RE.search(value) is None


def _clean(element: ET.Element) -> None:
    for name, value in list(element.attrib.items()):
        if not _attr_allowed(name, value):
            del element.attrib[name]
    for child in list(element):
        if not isinstance(child.tag, str) or _local_name(child.tag) not in _ALLOWED_TAGS:
            element.remove(child)
            continue
        _clean(child)


def sanitize_svg(raw: bytes) -> bytes:
    """返回净化后的 SVG 字节；无法安全处理时抛 :class:`SvgRejectedError`。"""
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SvgRejectedError("SVG 不是 UTF-8 文本") from exc
    if _FORBIDDEN_MARKUP_RE.search(text):
        raise SvgRejectedError("SVG 含 DOCTYPE / ENTITY 声明")
    try:
        root = ET.fromstring(text)  # noqa: S314 - DTD/实体已在上面拒绝
    except ET.ParseError as exc:
        raise SvgRejectedError(f"SVG 不是合法 XML: {exc}") from exc
    if _local_name(root.tag) != _ROOT_TAG:
        raise SvgRejectedError("SVG 根元素必须是 <svg>")
    _clean(root)
    return ET.tostring(root, encoding="unicode").encode("utf-8")
