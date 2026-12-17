"""Unified model-facing Office tool backed by the existing Office handlers."""

from __future__ import annotations

import json
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from app.office_docx.description import DOCX_OPS_DESCRIPTION
from app.office_xlsx.capabilities import current_xlsx_capabilities
from app.office_xlsx.description import xlsx_ops_description
from app.office_xlsx.range_constants import XLSX_READ_RANGE_MAX_CELLS
from app.primitives.tools import StructuredTool
from app.tools.office_docx_tool import office_docx
from app.tools.office_pptx_tool import office_pptx
from app.tools.office_read_tool import inspect_office_layout, read_office_content
from app.tools.office_version_tool import office_version
from app.tools.office_xlsx_range_tool import read_xlsx_range
from app.tools.office_xlsx_tool import apply_xlsx_changes, probe_xlsx_caps_in_background

OfficeReadableKind = Literal["auto", "docx", "pptx", "xlsx"]
OfficeEditableKind = Literal["docx", "pptx"]
# create_blank 仍只支持 docx/pptx；apply_changes 额外支持 xlsx（op 清单见 app/office_xlsx/description.py）。
OfficeApplyKind = Literal["docx", "pptx", "xlsx"]


class _OfficeAction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: str


class OfficeReadContent(_OfficeAction):
    action: Literal["read_content"]
    path: str
    kind: OfficeReadableKind = "auto"


class OfficeInspectLayout(_OfficeAction):
    action: Literal["inspect_layout"]
    path: str
    kind: OfficeReadableKind = "auto"


class OfficeReadRange(_OfficeAction):
    action: Literal["read_range"]
    path: str
    range: str = Field(min_length=1)
    sheet: str = ""


class OfficeCreateBlank(_OfficeAction):
    action: Literal["create_blank"]
    path: str
    kind: OfficeEditableKind
    action_name: str
    title: str = ""


class OfficeApplyChanges(_OfficeAction):
    action: Literal["apply_changes"]
    path: str
    kind: OfficeApplyKind
    action_name: str
    change_set: dict[str, Any]


class OfficeCheckpoint(_OfficeAction):
    action: Literal["checkpoint"]
    path: str
    action_name: str


class OfficeListVersions(_OfficeAction):
    action: Literal["list_versions"]
    path: str


class OfficeRestoreVersion(_OfficeAction):
    action: Literal["restore_version"]
    path: str
    action_name: str
    version_id: str = Field(min_length=1)


OfficeRequest = Annotated[
    OfficeReadContent
    | OfficeInspectLayout
    | OfficeReadRange
    | OfficeCreateBlank
    | OfficeApplyChanges
    | OfficeCheckpoint
    | OfficeListVersions
    | OfficeRestoreVersion,
    Field(discriminator="action"),
]
_OFFICE_REQUEST = TypeAdapter(OfficeRequest)


async def _dispatch_office(action: str, **kwargs: Any) -> str:
    request = _OFFICE_REQUEST.validate_python({"action": action, **kwargs})

    if isinstance(request, OfficeReadContent):
        try:
            return await read_office_content(request.path, request.kind)
        except Exception as exc:
            return f"office read_content error: {exc}"

    if isinstance(request, OfficeInspectLayout):
        try:
            return await inspect_office_layout(request.path, request.kind)
        except Exception as exc:
            return f"office inspect_layout error: {exc}"

    if isinstance(request, OfficeReadRange):
        return await read_xlsx_range(request.path, request.range, request.sheet or None)

    if isinstance(request, OfficeApplyChanges) and request.kind == "xlsx":
        return await apply_xlsx_changes(request.path, request.change_set, request.action_name)

    if isinstance(request, OfficeCreateBlank | OfficeApplyChanges):
        target = office_docx if request.kind == "docx" else office_pptx
        payload: dict[str, Any] = {
            "action": request.action,
            "path": request.path,
            "action_name": request.action_name,
            "title": request.title if isinstance(request, OfficeCreateBlank) else "",
            "change_set_json": (
                json.dumps(request.change_set, ensure_ascii=False) if isinstance(request, OfficeApplyChanges) else ""
            ),
        }
        return await target.coroutine(**payload)  # type: ignore[misc]

    if isinstance(request, OfficeCheckpoint):
        return await office_version.coroutine(  # type: ignore[misc]
            action="checkpoint",
            path=request.path,
            action_name=request.action_name,
            version_id="",
        )

    if isinstance(request, OfficeListVersions):
        return await office_version.coroutine(  # type: ignore[misc]
            action="list",
            path=request.path,
            action_name="",
            version_id="",
        )

    return await office_version.coroutine(  # type: ignore[misc]
        action="restore",
        path=request.path,
        action_name=request.action_name,
        version_id=request.version_id,
    )


_BASE_DESCRIPTION = (
    "Unified Office tool. Reads content, inspects layout, creates DOCX/PPTX, applies semantic ChangeSets, "
    "and creates, lists and restores Office versions. "
    "Versions: before and after modifying a Word/Excel/PPT file, save a restorable version point with checkpoint; list_versions shows existing versions, "
    "restore_version(version_id) restores one; the tool execution layer also records versions as a fallback."
    "\naction_name: short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words."
    '\nread_range (xlsx only): read one block of a sheet by A1 address, e.g. range="A1:F200", sheet="Sheet1" '
    "(sheet defaults to the first one). Use it instead of read_content for large workbooks; one call reads at most "
    f"{XLSX_READ_RANGE_MAX_CELLS} cells and says truncated when cut; output is one line per non-empty cell: address, value, =formula."
    "\napply_changes: get ids with inspect_layout first, then change by id; a missing id reports OFFICE_TARGET_NOT_FOUND and nothing in the batch is written."
    "\npptx ops (all take slide_index, shape_id): pptx_replace_paragraph_text{paragraph_id,text}, "
    "pptx_replace_text{text}, pptx_set_paragraph_style{paragraph_id,align}, "
    "pptx_set_run_style{paragraph_id,run_id,bold,italic,underline,font_family,font_size_hpt,color_hex}, "
    "pptx_set_shape_style{same fields as run,align}; ids come from slides[].shapes[]."
    "\npptx comment ops (take slide_index; comments come from slides[].comments[], new ones follow the "
    "file's comment_format): pptx_add_comment{author,text,shape_id? or x_emu+y_emu?}, "
    "pptx_reply_comment{parent_id,author,text}, pptx_update_comment{comment_id,text}, "
    "pptx_set_comment_done{comment_id,done} (modern comments only); pptx_delete_comment needs the "
    "user's approval and is rejected with OFFICE_OP_REQUIRES_APPROVAL." + DOCX_OPS_DESCRIPTION
)


def _office_description() -> str:
    """xlsx 那段按当前能力位拼（附录 A.8）。"""
    return _BASE_DESCRIPTION + xlsx_ops_description(current_xlsx_capabilities().ops)


office = StructuredTool.from_function(
    coroutine=_dispatch_office,
    name="office",
    description=_office_description(),
    args_schema=_OFFICE_REQUEST.json_schema(),
)


def sync_office_xlsx_capabilities() -> bool:
    """不等：按能力位缓存把 office 工具说明改成对应版本，没问到时在后台问一次。

    说明变了返回 True（调用方要重建图）。后台探测问到的结果在下一轮调这里时生效。
    """
    probe_xlsx_caps_in_background()
    description = _office_description()
    if description == office.description:
        return False
    office.description = description
    return True


ALL_OFFICE_TOOLS = [office]
