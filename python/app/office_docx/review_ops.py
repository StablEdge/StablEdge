"""Agent 组装的 docx ChangeSet：逐 op 校验并规范化，作者一律改写成 Agent 修订人。

为什么在 sidecar 再校验一遍（宿主 serde 与 worker 也会校验）：模型最常见的错误是字段名写成
inspect 里的 camelCase、漏掉 ``date``、把 id 写成数字，在这里就能给出指向字段的说明，不必等 worker
整批拒绝。更重要的是身份：``tracked.author`` 与新建 / 回复批注的 ``author`` 由这里强制写成
``DOCX_AGENT_REVISION_AUTHOR``，模型传来的作者、日期、缩写一律丢弃（日期由宿主按保存时间盖章）。

纯函数、不依赖 langchain / config：``file_approval`` 判定要不要弹通用确认卡时也会调用。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from app.agent.services.tool_protocol import OFFICE_TOOL
from app.office_docx.constants import (
    ACTION_APPLY,
    DOCX_AGENT_REVISION_AUTHOR,
    DOCX_AGENT_TRACKED_BY_DEFAULT,
    DOCX_APPROVAL_REQUIRED_OPS,
    DOCX_REVISION_KINDS,
    DOCX_REVISION_POSITION_FIELDS,
    OFFICE_DOCX_TOOL_NAME,
    OFFICE_OP_INVALID,
    OP_ACCEPT_ALL_REVISIONS,
    OP_ACCEPT_REVISION,
    OP_ADD_COMMENT,
    OP_DELETE_COMMENT,
    OP_REJECT_ALL_REVISIONS,
    OP_REJECT_REVISION,
    OP_REPLACE_PARAGRAPH_TEXT,
    OP_REPLY_COMMENT,
    OP_SET_COMMENT_DONE,
    OP_UPDATE_COMMENT,
)

DOC_KIND_DOCX = "docx"
#: 统一工具名与 docx 历史名；pptx 历史名不在内。
_DOCX_TOOL_NAMES = frozenset({OFFICE_TOOL, OFFICE_DOCX_TOOL_NAME})
_REVISION_OPTIONAL_TEXT = ("id", "move_name")
#: inspect 字段名（camelCase）→ op 字段名；模型照抄 inspect 时按这里纠正。
_CAMEL_ALIASES: dict[str, str] = {
    "revisionKind": "revision_kind",
    "blockId": "block_id",
    "paragraphId": "paragraph_id",
    "rowId": "row_id",
    "cellId": "cell_id",
    "sectionIndex": "section_index",
    "runIds": "run_ids",
    "moveName": "move_name",
    "commentId": "comment_id",
    "parentId": "parent_id",
}


class DocxChangeSetError(ValueError):
    """ChangeSet 不合法；消息带 ``[OFFICE_OP_INVALID]`` 前缀，原样回给模型。"""

    def __init__(self, index: int | None, message: str) -> None:
        where = f"ops[{index}]: " if index is not None else ""
        super().__init__(f"[{OFFICE_OP_INVALID}] {where}{message}. Nothing was written.")


def _uncamel(op: Mapping[str, Any]) -> dict[str, Any]:
    out = dict(op)
    for camel, snake in _CAMEL_ALIASES.items():
        if camel in out:
            value = out.pop(camel)
            out.setdefault(snake, value)
    return out


def _text(op: Mapping[str, Any], field: str, index: int, *, allow_empty: bool = True) -> str:
    value = op.get(field)
    if not isinstance(value, str) or (not allow_empty and not value.strip()):
        raise DocxChangeSetError(index, f"{field} must be a {'non-empty ' if not allow_empty else ''}string")
    return value


def _ident(op: Mapping[str, Any], field: str, index: int) -> str:
    """id 类字段：接受字符串或整数（模型常把批注 id 写成数字），统一成字符串。"""
    value = op.get(field)
    if isinstance(value, bool) or not isinstance(value, str | int) or not str(value).strip():
        raise DocxChangeSetError(index, f"{field} is required (string id from inspect)")
    return str(value)


def _offset(op: Mapping[str, Any], field: str, index: int) -> int | None:
    value = op.get(field)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise DocxChangeSetError(index, f"{field} must be a non-negative integer (UTF-16 offset)")
    return value


def _replace_text(op: Mapping[str, Any], index: int, tracked_default: bool) -> dict[str, Any]:
    out: dict[str, Any] = {
        "kind": OP_REPLACE_PARAGRAPH_TEXT,
        "paragraph_id": _ident(op, "paragraph_id", index),
        "text": _text(op, "text", index),
    }
    tracked = op.get("tracked", tracked_default)
    if tracked is None or tracked is False:
        return out
    if tracked is True or isinstance(tracked, Mapping):
        out["tracked"] = {"author": DOCX_AGENT_REVISION_AUTHOR}
        return out
    raise DocxChangeSetError(index, "tracked must be an object like {} or true")


def _revision_target(op: Mapping[str, Any], kind: str, index: int) -> dict[str, Any]:
    revision_kind = op.get("revision_kind")
    if revision_kind not in DOCX_REVISION_KINDS:
        raise DocxChangeSetError(index, "revision_kind must be the revision's kind value from inspect (e.g. ins, del)")
    if not isinstance(op.get("author"), str):
        raise DocxChangeSetError(index, "author must be the revision's author string from inspect")
    if "date" not in op or not (op["date"] is None or isinstance(op["date"], str)):
        raise DocxChangeSetError(index, "date is required: copy the revision's date from inspect (null allowed)")
    out: dict[str, Any] = {
        "kind": kind,
        "key": _ident(op, "key", index),
        "revision_kind": revision_kind,
        "author": op["author"],
        "date": op["date"],
    }
    for field in _REVISION_OPTIONAL_TEXT:
        if op.get(field) is not None:
            out[field] = _ident(op, field, index)
    for field in DOCX_REVISION_POSITION_FIELDS:
        value = op.get(field)
        if value is None:
            continue
        if field == "section_index":
            if isinstance(value, bool) or not isinstance(value, int):
                raise DocxChangeSetError(index, "section_index must be an integer")
            out[field] = value
        else:
            out[field] = _ident(op, field, index)
    if not any(field in out for field in DOCX_REVISION_POSITION_FIELDS):
        raise DocxChangeSetError(index, "give at least one position field: " + ", ".join(DOCX_REVISION_POSITION_FIELDS))
    run_ids = op.get("run_ids")
    if run_ids is not None:
        if not isinstance(run_ids, list) or not all(isinstance(item, str) for item in run_ids):
            raise DocxChangeSetError(index, "run_ids must be a list of run id strings")
        out["run_ids"] = list(run_ids)
    return out


def _revision_filter(op: Mapping[str, Any], kind: str, index: int) -> dict[str, Any]:
    out: dict[str, Any] = {"kind": kind}
    authors = op.get("authors")
    if authors is None:
        return out
    if not isinstance(authors, list) or not authors or not all(isinstance(a, str) for a in authors):
        raise DocxChangeSetError(index, "authors must be a non-empty list of author names, or omitted for all")
    out["authors"] = list(authors)
    return out


def _add_comment(op: Mapping[str, Any], index: int) -> dict[str, Any]:
    out: dict[str, Any] = {
        "kind": OP_ADD_COMMENT,
        "paragraph_id": _ident(op, "paragraph_id", index),
        "text": _text(op, "text", index, allow_empty=False),
        "author": DOCX_AGENT_REVISION_AUTHOR,
    }
    start, end = _offset(op, "start", index), _offset(op, "end", index)
    if start is not None and end is not None and start > end:
        raise DocxChangeSetError(index, "start must not be greater than end")
    if start is not None:
        out["start"] = start
    if end is not None:
        out["end"] = end
    return out


def _normalize_op(raw: Any, index: int, tracked_default: bool) -> dict[str, Any]:
    if not isinstance(raw, Mapping):
        raise DocxChangeSetError(index, "each op must be an object")
    op = _uncamel(raw)
    kind = op.get("kind")
    if kind == OP_REPLACE_PARAGRAPH_TEXT:
        return _replace_text(op, index, tracked_default)
    if kind in (OP_ACCEPT_REVISION, OP_REJECT_REVISION):
        return _revision_target(op, kind, index)
    if kind in (OP_ACCEPT_ALL_REVISIONS, OP_REJECT_ALL_REVISIONS):
        return _revision_filter(op, kind, index)
    if kind == OP_ADD_COMMENT:
        return _add_comment(op, index)
    if kind == OP_REPLY_COMMENT:
        return {
            "kind": kind,
            "parent_id": _ident(op, "parent_id", index),
            "text": _text(op, "text", index, allow_empty=False),
            "author": DOCX_AGENT_REVISION_AUTHOR,
        }
    if kind == OP_UPDATE_COMMENT:
        return {"kind": kind, "comment_id": _ident(op, "comment_id", index), "text": _text(op, "text", index)}
    if kind == OP_SET_COMMENT_DONE:
        if not isinstance(op.get("done"), bool):
            raise DocxChangeSetError(index, "done must be true or false")
        return {"kind": kind, "comment_id": _ident(op, "comment_id", index), "done": op["done"]}
    if kind == OP_DELETE_COMMENT:
        return {"kind": kind, "comment_id": _ident(op, "comment_id", index)}
    if not isinstance(kind, str) or not kind:
        raise DocxChangeSetError(index, "kind is required")
    # 其它 kind 原样交给宿主：不认识的由宿主 / worker 报 OFFICE_OP_UNSUPPORTED。
    return dict(raw)


def normalize_docx_change_set(
    change_set: Mapping[str, Any],
    *,
    tracked_default: bool = DOCX_AGENT_TRACKED_BY_DEFAULT,
) -> dict[str, Any]:
    """校验并返回规范化后的新 ChangeSet（不改入参）；不合法抛 :class:`DocxChangeSetError`。"""
    doc_kind = change_set.get("doc_kind", DOC_KIND_DOCX)
    if doc_kind != DOC_KIND_DOCX:
        raise DocxChangeSetError(None, 'doc_kind must be "docx"')
    ops = change_set.get("ops")
    if not isinstance(ops, list):
        raise DocxChangeSetError(None, "ops must be a list")
    return {
        "doc_kind": DOC_KIND_DOCX,
        "ops": [_normalize_op(op, index, tracked_default) for index, op in enumerate(ops)],
    }


def ops_requiring_approval(change_set: Mapping[str, Any]) -> list[str]:
    """这批里每次都要用户单独批准的 op kind（去重、按首次出现排序；与宿主同口径）。"""
    found: list[str] = []
    ops = change_set.get("ops")
    for op in ops if isinstance(ops, list) else []:
        kind = op.get("kind") if isinstance(op, Mapping) else None
        if isinstance(kind, str) and kind in DOCX_APPROVAL_REQUIRED_OPS and kind not in found:
            found.append(kind)
    return found


def _raw_change_set(tool_input: Mapping[str, Any]) -> Mapping[str, Any]:
    change_set = tool_input.get("change_set")
    if isinstance(change_set, Mapping):
        return change_set
    raw = tool_input.get("change_set_json")
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
        except ValueError:
            return {}
        return parsed if isinstance(parsed, Mapping) else {}
    return {}


def docx_call_requires_approval(tool_name: str, tool_input: Mapping[str, Any] | None) -> bool:
    """一次 office(kind=docx) / office_docx 的 apply_changes 是否带高风险 op（由工具内单次审批卡负责）。"""
    args = tool_input or {}
    if tool_name not in _DOCX_TOOL_NAMES or str(args.get("action") or "") != ACTION_APPLY:
        return False
    kind = str(args.get("kind") or DOC_KIND_DOCX)
    return kind == DOC_KIND_DOCX and bool(ops_requiring_approval(_raw_change_set(args)))
