"""编辑器选区引用的请求 DTO：代码选区（`code_references`）、Office 选区（`office_references`），
以及输入框里插件包裹的说明（`plugin_chips`）。

自 `contracts` 拆出；调用方仍可从 `contracts` 导入，wire shape 不变。
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class CodeReferenceItem(BaseModel):
    """编辑器选区结构化引用：用户在富编辑器复制的一段行范围，作为精确代码
    上下文随消息下发。

    `path` 已由前端按对话语义换算（全局=绝对路径，项目=工作区相对路径），
    sidecar 不再二次解析；`text` 为选区内容快照，可能因上限被截断
    （`truncated=True`）。`name` / `language_id` 仅用于上下文展示。
    """

    path: str
    name: str = ""
    start_line: int
    end_line: int
    text: str = ""
    language_id: str | None = None
    truncated: bool = False


class OfficeReferenceItem(BaseModel):
    """Word / Excel / PowerPoint 编辑器里复制的一段选区（前端 `sendDispatch` 的 `office_references`）。

    `path` 与代码引用同口径（前端已换算）；`label` 是前端算好的位置说明（如 `L3-L7`、
    `Sheet1 A1:B3`、`第 3 页`）；`locator` 是结构化位置，按 `kind` 各有字段，sidecar 只透传不解析；
    `text` 为选区文字快照，前端已按上限截断（`truncated=True`）。字段宽松：旧前端缺字段时取默认值。
    """

    kind: str = ""
    path: str
    name: str = ""
    label: str = ""
    locator: dict[str, Any] = Field(default_factory=dict)
    text: str = ""
    truncated: bool = False


class PluginChipItem(BaseModel):
    """输入框里一个插件包裹的 ref 与说明（宿主 `request/plugin_chip.rs` 的 `PluginChipNote`）。

    正文里只有 `<plugin-chip:["label","pluginId","chipId","ref"]>` 标记；宿主已丢掉 id 为空或超限的条目，
    这里不再拒请求，渲染时兜底截断。`text` 是插件给的说明，按不可信数据处理。可选字段与 Rust
    `Option` 对应，缺省或 null 都取 None。
    """

    plugin_id: str
    plugin_name: str | None = None
    chip_id: str
    label: str = ""
    ref: str | None = None
    text: str | None = None
