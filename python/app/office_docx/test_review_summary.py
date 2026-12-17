"""inspect 摘要：blocks 去修订细节、revisions / comments 截断与截短、reviewSummary 计数，read_content 文本行。"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.office_docx.constants import (
    DOCX_INSPECT_COMMENT_TEXT_CHARS,
    DOCX_INSPECT_MAX_COMMENTS,
    DOCX_INSPECT_MAX_REVISIONS,
    DOCX_INSPECT_REVISION_TEXT_CHARS,
)
from app.office_docx.review_summary import compact_docx_inspect, review_summary, review_text_lines
from app.tools.office_read_tool import inspect_office_layout, read_office_content


def _revision(index: int) -> dict[str, Any]:
    return {
        "key": f"rev{index}",
        "id": str(index),
        "author": "Alice" if index % 2 else "Bob",
        "date": None if index == 0 else "2026-02-01T10:00:00Z",
        "kind": "runFormat" if index == 1 else "ins",
        "blockId": "p0",
        "paragraphId": "p0",
        "runIds": ["r1"],
        "text": "x" * (DOCX_INSPECT_REVISION_TEXT_CHARS + 20),
        "formatChange": {"changes": [{"property": "bold", "before": False, "after": True}]} if index == 1 else None,
    }


def _comment(index: int, done: bool = False) -> dict[str, Any]:
    position = {"blockId": "p0", "paragraphId": "p0", "runId": "r0", "offset": index}
    return {
        "id": str(index),
        "author": "Carol",
        "initials": "C",
        "date": "2026-02-01T10:00:00Z",
        "text": "note " + "y" * DOCX_INSPECT_COMMENT_TEXT_CHARS,
        "paragraphs": ["note"],
        "done": done,
        "anchor": {"start": position, "end": position, "reference": position},
    }


def _model(revisions: int, comments: int) -> dict[str, Any]:
    run = {
        "id": "r1",
        "text": "inserted",
        "revision": {"kind": "ins", "id": "1", "author": "Bob", "date": None},
        "deletedText": "gone",
        "commentIds": ["0"],
        "formatChange": {"changes": []},
    }
    block = {"kind": "paragraph", "id": "p0", "text": "inserted", "runs": [run], "markRevision": {"kind": "ins"}}
    table = {"kind": "table", "id": "t0", "rows": [{"id": "t0r0", "revision": {"kind": "rowIns"}, "cells": []}]}
    return {
        "page": {"widthTwips": 12240},
        "blocks": [block, table],
        "revisions": [_revision(i) for i in range(revisions)],
        "comments": [_comment(i, done=i == 0) for i in range(comments)],
    }


def test_blocks_drop_review_details_but_keep_text_ids_and_mark_revision() -> None:
    compact = compact_docx_inspect(_model(2, 1))
    block = compact["blocks"][0]
    assert block["text"] == "inserted" and block["markRevision"] == {"kind": "ins"}
    assert block["runs"] == [{"id": "r1", "text": "inserted"}]
    assert compact["blocks"][1]["rows"][0] == {"id": "t0r0", "cells": []}
    assert compact["page"] == {"widthTwips": 12240}


def test_revision_entries_keep_op_fields_clip_text_and_fold_format_changes() -> None:
    compact = compact_docx_inspect(_model(2, 0))
    first, second = compact["revisions"]
    assert first["date"] is None and "date" in first  # null 也要原样给出，accept / reject 必须回传
    assert first["text"].endswith("…") and len(first["text"]) == DOCX_INSPECT_REVISION_TEXT_CHARS + 1
    assert {"key", "kind", "id", "author", "blockId", "paragraphId", "runIds"} <= first.keys()
    assert "formatChange" not in second and second["formatProps"] == ["bold"]
    assert "comments" not in compact


def test_long_lists_are_truncated_with_counts_and_note() -> None:
    total_revisions, total_comments = DOCX_INSPECT_MAX_REVISIONS + 5, DOCX_INSPECT_MAX_COMMENTS + 3
    compact = compact_docx_inspect(_model(total_revisions, total_comments))
    assert len(compact["revisions"]) == DOCX_INSPECT_MAX_REVISIONS
    assert len(compact["comments"]) == DOCX_INSPECT_MAX_COMMENTS
    summary = compact["reviewSummary"]
    assert summary["revisions"]["total"] == total_revisions
    assert summary["revisions"]["shown"] == DOCX_INSPECT_MAX_REVISIONS
    assert sum(summary["revisions"]["byAuthor"].values()) == total_revisions
    assert summary["revisions"]["byKind"]["runFormat"] == 1
    assert summary["comments"] == {
        "total": total_comments,
        "shown": DOCX_INSPECT_MAX_COMMENTS,
        "open": total_comments - 1,
        "done": 1,
    }
    assert summary["truncated"] is True
    assert f"{DOCX_INSPECT_MAX_REVISIONS} of {total_revisions} revisions" in summary["note"]
    assert f"{DOCX_INSPECT_MAX_COMMENTS} of {total_comments} comments" in summary["note"]


def test_comment_entries_are_clipped_and_anchor_is_reduced() -> None:
    entry = compact_docx_inspect(_model(0, 1))["comments"][0]
    assert entry["text"].endswith("…") and len(entry["text"]) == DOCX_INSPECT_COMMENT_TEXT_CHARS + 1
    assert entry["anchor"] == {
        "start": {"blockId": "p0", "paragraphId": "p0", "offset": 0},
        "end": {"blockId": "p0", "paragraphId": "p0", "offset": 0},
    }
    assert "initials" not in entry and "paragraphs" not in entry


def test_blocks_drop_editor_only_para_id_and_keep_positional_ids() -> None:
    paragraph = {"kind": "paragraph", "id": "p0", "paraId": "1A2B3C4D", "text": "a", "runs": []}
    compact = compact_docx_inspect({"page": {}, "blocks": [paragraph]})
    assert compact["blocks"] == [{"kind": "paragraph", "id": "p0", "text": "a", "runs": []}]


def test_document_without_review_has_no_summary_and_no_note() -> None:
    model = {"page": {}, "blocks": [{"kind": "paragraph", "id": "p0", "text": "a", "runs": []}]}
    assert compact_docx_inspect(model) == model
    assert review_summary(model)["truncated"] is False and "note" not in review_summary(model)
    assert review_text_lines(model) == []


def test_review_text_lines_list_counts_authors_and_open_comments() -> None:
    lines = review_text_lines(_model(3, 2))
    assert lines[0] == "[批注与修订]"
    assert lines[1].startswith("修订 3 处") and "Bob 2" in lines[1]
    assert lines[2] == "批注 2 条，未解决 1 条"
    assert lines[3].startswith("  #1 Carol: note")


@pytest.mark.asyncio
async def test_office_read_paths_use_the_compact_model() -> None:
    proxy = AsyncMock()
    proxy.office_docx_inspect = AsyncMock(return_value=_model(DOCX_INSPECT_MAX_REVISIONS + 1, 1))
    with patch("app.tools.office_read_tool._proxy", return_value=proxy):
        layout = json.loads(await inspect_office_layout("r.docx"))
        text = await read_office_content("r.docx")
    assert layout["reviewSummary"]["truncated"] is True
    assert "deletedText" not in json.dumps(layout)
    assert "[批注与修订]" in text and text.index("[批注与修订]") < text.index("P1:")
