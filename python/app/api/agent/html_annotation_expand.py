"""把用户消息里的 HTML 预览注释标记展开成 ``<annotation>`` XML（0.4.5 §2.28）。

前端把每条注释内联成 ``<html-annotation:{json}>``（字段见 ``protocol/html-annotation-v1``，
JSON 里的 ``<`` / ``>`` 以 ``\\u003c`` / ``\\u003e`` 转义，所以标记本身不含尖括号）。
这里在发给模型前把它换成结构化 XML：

- ``text`` / ``html`` 来自预览页面，是**不可信数据**：放进 CDATA，并标 ``source="page"``；
  CDATA 里出现 ``]]>`` 时拆成 ``]]]]><![CDATA[>``，页面内容无法提前结束 CDATA。
- 解码后的 JSON 可能重新出现 ``<definition-body>`` 这类分段标签（编码时它们藏在
  ``\\u003c`` 里，``escape_definition_tags`` 看不到），所以展开结果整体再过一遍分段标签转义。
- 各字段按契约上限再截一次；一条消息最多展开 ``HTML_ANNOTATION_MAX_PER_MESSAGE`` 条，
  多出的换成一个占位元素。JSON 解不开或字段不对的标记原样保留。
- 连续的多条注释（之间只有空白）包进同一个 ``<annotations>``。
- 可选字段（schema_version 仍为 1）：``styles``（计算样式，页面内容）展开成
  ``<styles source="page" .../>``，值逐个 XML 属性转义；``targets``（多选的其余元素）逐项展开成
  ``<target>``，超过 ``HTML_ANNOTATION_MAX_TARGETS`` 的部分换成一个占位元素。有 ``lines`` 时总带
  ``approx``。没有这些字段的旧标记，展开结果与旧版逐字节一致。
- ``kind="area"`` 不额外输出说明：框选的语义（rect 为用户画的框、selector 只是提示）写在提示词里。

当前轮与历史轮共用 ``_build_human_message``，展开逻辑是纯函数，回放逐字节一致。
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any
from xml.sax.saxutils import quoteattr

from app.agent.prompts.definition import escape_definition_tags
from app.api.agent.generated_html_annotation import (
    HTML_ANNOTATION_COMMENT_MAX_CHARS,
    HTML_ANNOTATION_HTML_MAX_CHARS,
    HTML_ANNOTATION_MAX_PER_MESSAGE,
    HTML_ANNOTATION_MAX_TARGETS,
    HTML_ANNOTATION_SELECTOR_MAX_CHARS,
    HTML_ANNOTATION_STYLE_VALUE_MAX_CHARS,
    HTML_ANNOTATION_TEXT_MAX_CHARS,
    SCHEMA_VERSION,
)

MARKER_PREFIX = "<html-annotation:"
MARKER_SUFFIX = ">"
#: 标记内的 JSON 不含尖括号与换行（前端已转义），据此界定标记边界。
_MARKER_RE = re.compile(r"<html-annotation:(\{[^<>\r\n]*\})>")
#: 两条标记之间只有空白时算作同一组。
_GROUP_RE = re.compile(r"(?:<html-annotation:\{[^<>\r\n]*\}>\s*)+")

CDATA_OPEN = "<![CDATA["
CDATA_CLOSE = "]]>"
_CDATA_CLOSE_SPLIT = "]]]]><![CDATA[>"
TRUNCATION_SUFFIX = "…"
GROUP_TAG = "annotations"
ITEM_TAG = "annotation"
OMITTED_TAG = "annotation-omitted"
STYLES_TAG = "styles"
TARGET_TAG = "target"
TARGET_OMITTED_TAG = "target-omitted"
#: 契约里的样式键 → 输出属性名（用 CSS 属性名，模型更熟悉）。
STYLE_ATTRS: tuple[tuple[str, str], ...] = (
    ("color", "color"),
    ("background", "background"),
    ("font_size", "font-size"),
    ("font_family", "font-family"),
    ("display", "display"),
    ("position", "position"),
)
_RECT_KEYS = ("left", "top", "width", "height")
SOURCE_HTML_PREVIEW = "html-preview"
SOURCE_PAGE = "page"
SOURCE_USER = "user"
_TAG_MAX_CHARS = 64
_ATTR_MAX_CHARS = 1024


def cdata(text: str) -> str:
    """把任意文本包成 CDATA；``]]>`` 拆开，保证内容不能提前结束 CDATA 段。"""
    return f"{CDATA_OPEN}{text.replace(CDATA_CLOSE, _CDATA_CLOSE_SPLIT)}{CDATA_CLOSE}"


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit] + TRUNCATION_SUFFIX


def _str(data: Mapping[str, Any], key: str, limit: int) -> str | None:
    value = data.get(key)
    return _clip(value, limit) if isinstance(value, str) else None


def _int(data: Mapping[str, Any], key: str) -> int | None:
    value = data.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def parse_marker_json(raw: str) -> dict[str, Any] | None:
    """解析标记里的 JSON，校验必需字段；不合格返回 None（调用方原样保留标记）。"""
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get("schema_version") != SCHEMA_VERSION:
        return None
    if _int(data, "id") is None or not _str(data, "file", _ATTR_MAX_CHARS):
        return None
    if not _str(data, "comment", HTML_ANNOTATION_COMMENT_MAX_CHARS):
        return None
    return data


def _join_attrs(pairs: list[tuple[str, str | None]]) -> str:
    return "".join(f" {name}={quoteattr(value)}" for name, value in pairs if value)


def _location_pairs(data: Mapping[str, Any]) -> list[tuple[str, str | None]]:
    """tag / selector / rect：主元素与多选目标共用。"""
    pairs: list[tuple[str, str | None]] = [
        ("tag", _str(data, "tag", _TAG_MAX_CHARS)),
        ("selector", _str(data, "selector", HTML_ANNOTATION_SELECTOR_MAX_CHARS)),
    ]
    rect = [_int(data, key) for key in _RECT_KEYS]
    if all(value is not None for value in rect):
        pairs.append(("rect", ",".join(str(value) for value in rect)))
    return pairs


def _line_pairs(data: Mapping[str, Any]) -> list[tuple[str, str | None]]:
    """有 lines 时总带 approx（true/false）；没有 lines 就不带。"""
    lines = _str(data, "lines", _TAG_MAX_CHARS)
    if not lines:
        return []
    return [("lines", lines), ("approx", "true" if data.get("approx") is True else "false")]


def _attrs(data: Mapping[str, Any]) -> str:
    pairs: list[tuple[str, str | None]] = [
        ("id", str(_int(data, "id"))),
        ("file", _str(data, "file", _ATTR_MAX_CHARS)),
        ("kind", _str(data, "kind", _TAG_MAX_CHARS)),
        *_location_pairs(data),
        ("screenshot", _str(data, "screenshot", _ATTR_MAX_CHARS)),
        *_line_pairs(data),
    ]
    return _join_attrs(pairs)


def render_styles(styles: object) -> str:
    """计算样式 → ``<styles source="page" .../>``；值是页面内容，逐个属性转义并截断。没有样式返回空串。"""
    if not isinstance(styles, Mapping):
        return ""
    pairs = [(attr, _str(styles, key, HTML_ANNOTATION_STYLE_VALUE_MAX_CHARS)) for key, attr in STYLE_ATTRS]
    if not any(value for _, value in pairs):
        return ""
    return f'<{STYLES_TAG} source="{SOURCE_PAGE}"{_join_attrs(pairs)}/>\n'


def render_target(target: Mapping[str, Any]) -> str:
    """多选的一个其余元素 → ``<target>``：定位属性 + 页面文本片段 + 样式。"""
    text = _str(target, "text", HTML_ANNOTATION_TEXT_MAX_CHARS) or ""
    attrs = _join_attrs([*_location_pairs(target), *_line_pairs(target)])
    return (
        f"<{TARGET_TAG}{attrs}>\n"
        f'<text source="{SOURCE_PAGE}">{cdata(text)}</text>\n'
        f"{render_styles(target.get('styles'))}"
        f"</{TARGET_TAG}>\n"
    )


def render_targets(targets: object) -> str:
    """逐项展开 targets；不是对象的项跳过，超出上限的部分换成一个占位元素。"""
    if not isinstance(targets, list):
        return ""
    items = [target for target in targets if isinstance(target, Mapping)]
    rendered = "".join(render_target(target) for target in items[:HTML_ANNOTATION_MAX_TARGETS])
    extra = len(items) - HTML_ANNOTATION_MAX_TARGETS
    if extra > 0:
        rendered += f'<{TARGET_OMITTED_TAG} count="{extra}" reason="limit"/>\n'
    return rendered


def render_annotation(data: Mapping[str, Any]) -> str:
    """一条注释 → ``<annotation>``：属性放定位信息，正文三段都进 CDATA，可选的样式与多选目标排在最后。"""
    comment = _str(data, "comment", HTML_ANNOTATION_COMMENT_MAX_CHARS) or ""
    text = _str(data, "text", HTML_ANNOTATION_TEXT_MAX_CHARS) or ""
    html = _str(data, "html", HTML_ANNOTATION_HTML_MAX_CHARS) or ""
    return (
        f"<{ITEM_TAG}{_attrs(data)}>\n"
        f'<comment source="{SOURCE_USER}">{cdata(comment)}</comment>\n'
        f'<text source="{SOURCE_PAGE}">{cdata(text)}</text>\n'
        f'<html source="{SOURCE_PAGE}">{cdata(html)}</html>\n'
        f"{render_styles(data.get('styles'))}"
        f"{render_targets(data.get('targets'))}"
        f"</{ITEM_TAG}>"
    )


class _Expander:
    """逐组展开，跨组累计条数，保证整条消息不超过上限。"""

    def __init__(self) -> None:
        self.expanded = 0

    def group(self, match: re.Match[str]) -> str:
        block = match.group(0)
        trailing = block[len(block.rstrip()) :]
        items: list[str] = []
        for marker in _MARKER_RE.finditer(block):
            data = parse_marker_json(marker.group(1))
            if data is None:
                items.append(marker.group(0))
                continue
            if self.expanded >= HTML_ANNOTATION_MAX_PER_MESSAGE:
                items.append(f'<{OMITTED_TAG} id="{_int(data, "id")}" reason="limit"/>')
                continue
            self.expanded += 1
            items.append(escape_definition_tags(render_annotation(data)))
        rendered = [item for item in items if not item.startswith(MARKER_PREFIX)]
        if not rendered:
            return block
        body = "\n".join(items)
        return f'<{GROUP_TAG} source="{SOURCE_HTML_PREVIEW}" count="{len(rendered)}">\n{body}\n</{GROUP_TAG}>{trailing}'


def expand_html_annotations(content: str) -> str:
    """展开消息里全部 HTML 注释标记；不含标记时原样返回（零开销快速路径）。"""
    if MARKER_PREFIX not in content:
        return content
    return _GROUP_RE.sub(_Expander().group, content)
