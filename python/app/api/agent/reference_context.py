"""head 的 references 键：代码引用、同事内容、Office 选区、插件包裹说明四类块按固定顺序拼接。

自 `definition_message` 拆出，原导入路径仍可用。

顺序与无 head 链路（`legacy_user_content`）一致：代码块 → 同事请求与转发块 → Office 选区块 → 插件包裹说明块。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.team_hooks import ColleagueReq, ShareRefs, format_share_context, share_head_values

from .contracts import MessageRequest
from .message_builder import format_code_references
from .office_references import OFFICE_REFERENCES_FIELD, format_office_references
from .plugin_chip_references import PLUGIN_CHIPS_FIELD, format_plugin_chip_references
from .reference_contracts import CodeReferenceItem, OfficeReferenceItem, PluginChipItem

#: 轮初 head 计算上下文里代码引用的键（invocation 里一直用这个名字）。
CODE_REFERENCES_FIELD = "code_references"


def references_value(
    refs: list[CodeReferenceItem] | None,
    share_refs: ShareRefs = None,
    colleague: ColleagueReq = None,
    *,
    office_refs: list[OfficeReferenceItem] | None = None,
    plugin_chips: list[PluginChipItem] | None = None,
) -> str:
    """代码引用、同事内容、Office 选区与插件包裹说明共用 references 键；都没有时为空串。"""
    blocks = (
        format_code_references(refs),
        format_share_context(share_refs, colleague),
        format_office_references(office_refs),
        format_plugin_chip_references(plugin_chips),
    )
    return "\n\n".join(block for block in blocks if block)


def references_head(ctx: Mapping[str, Any]) -> str:
    """HEAD_REFERENCES 提供者：从轮初 head 计算上下文取四类引用（旧调用方缺后两个键时照常工作）。"""
    return references_value(
        ctx[CODE_REFERENCES_FIELD],
        *share_head_values(ctx),
        office_refs=ctx.get(OFFICE_REFERENCES_FIELD),
        plugin_chips=ctx.get(PLUGIN_CHIPS_FIELD),
    )


def refs_head_ctx(req: MessageRequest) -> dict[str, Any]:
    """轮初 head 计算上下文里随消息下发的引用：编辑器选区（代码 / Office）与插件包裹说明。"""
    return {
        CODE_REFERENCES_FIELD: req.code_references,
        OFFICE_REFERENCES_FIELD: req.office_references,
        PLUGIN_CHIPS_FIELD: req.plugin_chips,
    }
