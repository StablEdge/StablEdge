"""foot 的 `requested_pack`：用户在输入框「/」里召唤的能力合集。

包里的 Skill、插件、MCP、CLI 已由前端展开进 `requested_skills` / `requested_capabilities`，这里不重复，
只写包名、哪些 Skill 不预先放行（导入的包），以及包里的云端知识库文件夹该怎么用。
"""

from __future__ import annotations

import json

from app.knowledge.constants import ACTION_LIST, ACTION_RETRIEVE, ACTION_SEARCH, KNOWLEDGE_TOOL_NAME
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME, TOOL_SEARCH_TOOL_NAME

from .contracts import MessageRequest
from .pack_contracts import PackRef, unapproved_pack_skills

_INTRO = (
    "The user summoned these Capability Collections (能力合集) for this message only. "
    "Their Skills, plugins, MCP servers and CLIs "
    "are already listed in requested_skills / requested_capabilities; use them where they fit the request."
)
_KB_GUIDE = (
    "Cloud knowledge-base folders in the collections: consult them when the request needs their content. "
    f'Fetch the {KNOWLEDGE_TOOL_NAME} tool with {TOOL_SEARCH_TOOL_NAME}(query="select:{KNOWLEDGE_TOOL_NAME}"), '
    f"then call it via {CALL_DEFERRED_TOOL_NAME} with library_uuid set to the folder id: "
    f'"{ACTION_RETRIEVE}" for passages by question, "{ACTION_SEARCH}" for keywords, "{ACTION_LIST}" to browse.'
)
_UNAPPROVED_GUIDE = (
    "These Skills came from imported collections, so their allowed-tools are not pre-approved for this turn; "
    "the usual tool approval rules apply until the Skill is actually loaded:"
)


def _name(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def _pack_line(pack: PackRef) -> str:
    return f"- {_name(pack.name)} (v{pack.version})"


def _folder_lines(packs: list[PackRef]) -> list[str]:
    seen: set[str] = set()
    lines: list[str] = []
    for pack in packs:
        for folder in pack.kb_folders:
            if folder.id in seen:
                continue
            seen.add(folder.id)
            title = _name(folder.title or folder.id)
            lines.append(f"- {title}: library_uuid {_name(folder.id)} (from {_name(pack.name)})")
    return lines


def requested_pack_value(req: MessageRequest) -> str:
    """foot 的 `requested_pack` 取值；没有召唤包时为空串（该键不写）。"""
    packs = list(req.explicit_packs or ())
    if not packs:
        return ""
    lines = [_INTRO, *(_pack_line(pack) for pack in packs)]
    folders = _folder_lines(packs)
    if folders:
        lines.extend([_KB_GUIDE, *folders])
    unapproved = sorted(unapproved_pack_skills(packs))
    if unapproved:
        lines.append(f"{_UNAPPROVED_GUIDE} {json.dumps(unapproved, ensure_ascii=False)}.")
    return "\n".join(lines)
