"""inspect 结果给模型前的批注 / 修订压缩：去掉 blocks 里逐 run 的修订细节，修订 / 批注各设上限并附摘要。

宿主返回的版式模型给编辑器用，修订细节同时出现在 run 上和文档级 ``revisions[]`` 里；大文档几百上千条修订时
全量 JSON 会挤爆上下文。给模型的口径：

- ``blocks``：保留文字、id、样式；删掉 run / 段落 / 行 / 单元格上的修订细节（``DOCX_BLOCK_REVIEW_FIELDS``），
  段落的 ``markRevision`` 很短，保留；只给编辑器用的字段（``DOCX_BLOCK_EDITOR_ONLY_FIELDS``，如段落 paraId）也去掉。
- ``revisions``：文档顺序的前 ``DOCX_INSPECT_MAX_REVISIONS`` 条，只留定位字段与截短的 ``text``，
  格式修订的明细折成 ``formatProps``（改了哪些属性）。字段名仍是 inspect 的 camelCase。
- ``comments``：前 ``DOCX_INSPECT_MAX_COMMENTS`` 条，正文截短，锚点只留 blockId / paragraphId / offset。
- ``reviewSummary``：总数、按作者 / 种类计数、批注未解决数；截断时 ``truncated`` 为真并写明总数。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping
from typing import Any

from app.office_docx.constants import (
    DOCX_BLOCK_EDITOR_ONLY_FIELDS,
    DOCX_BLOCK_REVIEW_FIELDS,
    DOCX_INSPECT_COMMENT_TEXT_CHARS,
    DOCX_INSPECT_MAX_COMMENTS,
    DOCX_INSPECT_MAX_REVISIONS,
    DOCX_INSPECT_REVISION_TEXT_CHARS,
    DOCX_READ_MAX_AUTHORS,
    DOCX_READ_MAX_OPEN_COMMENTS,
    DOCX_REVISION_SUMMARY_FIELDS,
)

ELLIPSIS = "…"
_BLOCK_DROPPED_FIELDS = DOCX_BLOCK_REVIEW_FIELDS | DOCX_BLOCK_EDITOR_ONLY_FIELDS
_ANCHOR_FIELDS = ("blockId", "paragraphId", "offset")
_COMMENT_FIELDS = ("id", "author", "date", "done", "parentId")
TRUNCATED_NOTE = (
    "Only the first {shown} of {total} {what} are listed (document order). "
    "Handle these first and inspect again to see the rest."
)


def _clip(text: Any, limit: int) -> str:
    value = str(text or "")
    return value if len(value) <= limit else value[:limit] + ELLIPSIS


def _strip_review(node: Any) -> Any:
    if isinstance(node, list):
        return [_strip_review(item) for item in node]
    if isinstance(node, Mapping):
        return {key: _strip_review(value) for key, value in node.items() if key not in _BLOCK_DROPPED_FIELDS}
    return node


def _revision_entry(revision: Mapping[str, Any]) -> dict[str, Any]:
    entry = {field: revision[field] for field in DOCX_REVISION_SUMMARY_FIELDS if revision.get(field) is not None}
    entry["date"] = revision.get("date")  # 必须原样回传（null 也要），所以总是给出
    if revision.get("text"):
        entry["text"] = _clip(revision["text"], DOCX_INSPECT_REVISION_TEXT_CHARS)
    change = revision.get("formatChange")
    if isinstance(change, Mapping):
        props = [str(item.get("property")) for item in change.get("changes") or [] if isinstance(item, Mapping)]
        entry["formatProps"] = props
    return entry


def _anchor(anchor: Any) -> dict[str, Any] | None:
    if not isinstance(anchor, Mapping):
        return None
    out: dict[str, Any] = {}
    for side in ("start", "end"):
        position = anchor.get(side)
        if isinstance(position, Mapping):
            out[side] = {field: position.get(field) for field in _ANCHOR_FIELDS}
    return out or None


def _comment_entry(comment: Mapping[str, Any]) -> dict[str, Any]:
    entry = {field: comment[field] for field in _COMMENT_FIELDS if comment.get(field) is not None}
    entry["text"] = _clip(comment.get("text"), DOCX_INSPECT_COMMENT_TEXT_CHARS)
    entry["anchor"] = _anchor(comment.get("anchor"))
    return entry


def _dicts(value: Any) -> list[Mapping[str, Any]]:
    return [item for item in value if isinstance(item, Mapping)] if isinstance(value, list) else []


def review_summary(model: Mapping[str, Any]) -> dict[str, Any]:
    """批注 / 修订计数摘要（不含条目本身）。"""
    revisions = _dicts(model.get("revisions"))
    comments = _dicts(model.get("comments"))
    done = sum(1 for comment in comments if comment.get("done"))
    summary: dict[str, Any] = {
        "revisions": {
            "total": len(revisions),
            "shown": min(len(revisions), DOCX_INSPECT_MAX_REVISIONS),
            "byAuthor": dict(Counter(str(r.get("author") or "") for r in revisions)),
            "byKind": dict(Counter(str(r.get("kind") or "") for r in revisions)),
        },
        "comments": {
            "total": len(comments),
            "shown": min(len(comments), DOCX_INSPECT_MAX_COMMENTS),
            "open": len(comments) - done,
            "done": done,
        },
    }
    notes = [
        TRUNCATED_NOTE.format(shown=part["shown"], total=part["total"], what=name)
        for name, part in summary.items()
        if part["total"] > part["shown"]
    ]
    summary["truncated"] = bool(notes)
    if notes:
        summary["note"] = " ".join(notes)
    return summary


def compact_docx_inspect(model: Mapping[str, Any]) -> dict[str, Any]:
    """给模型的 inspect 结果；没有批注 / 修订的文档只去掉空字段，内容不变。"""
    out = {key: value for key, value in model.items() if key not in ("blocks", "revisions", "comments")}
    out["blocks"] = _strip_review(model.get("blocks") or [])
    revisions = _dicts(model.get("revisions"))
    comments = _dicts(model.get("comments"))
    if revisions:
        out["revisions"] = [_revision_entry(r) for r in revisions[:DOCX_INSPECT_MAX_REVISIONS]]
    if comments:
        out["comments"] = [_comment_entry(c) for c in comments[:DOCX_INSPECT_MAX_COMMENTS]]
    if revisions or comments:
        out["reviewSummary"] = review_summary(model)
    return out


def review_text_lines(model: Mapping[str, Any]) -> list[str]:
    """read_content 文本摘要里的批注 / 修订几行；没有时为空。"""
    summary = review_summary(model)
    revisions, comments = summary["revisions"], summary["comments"]
    if not revisions["total"] and not comments["total"]:
        return []
    lines = ["[批注与修订]"]
    if revisions["total"]:
        authors = Counter(revisions["byAuthor"]).most_common(DOCX_READ_MAX_AUTHORS)
        by_author = "、".join(f"{name or '(未署名)'} {count}" for name, count in authors)
        lines.append(f"修订 {revisions['total']} 处（{by_author}）")
    if comments["total"]:
        lines.append(f"批注 {comments['total']} 条，未解决 {comments['open']} 条")
        open_comments = [c for c in _dicts(model.get("comments")) if not c.get("done")]
        for comment in open_comments[:DOCX_READ_MAX_OPEN_COMMENTS]:
            text = _clip(comment.get("text"), DOCX_INSPECT_COMMENT_TEXT_CHARS)
            lines.append(f"  #{comment.get('id')} {comment.get('author') or ''}: {text}")
    return lines
