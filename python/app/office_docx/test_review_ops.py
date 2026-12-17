"""Agent docx ChangeSet 规范化：每个 op 的合法 / 非法用例、作者强制、tracked 默认值、camelCase 纠正。"""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.office_docx.constants import (
    DOCX_AGENT_REVISION_AUTHOR,
    DOCX_AGENT_TRACKED_BY_DEFAULT,
    OP_ACCEPT_ALL_REVISIONS,
    OP_DELETE_COMMENT,
    OP_REJECT_ALL_REVISIONS,
)
from app.office_docx.review_ops import (
    DocxChangeSetError,
    docx_call_requires_approval,
    normalize_docx_change_set,
    ops_requiring_approval,
)


def _one(op: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
    return normalize_docx_change_set({"doc_kind": "docx", "ops": [op]}, **kwargs)["ops"][0]


def _invalid(op: dict[str, Any], fragment: str) -> None:
    with pytest.raises(DocxChangeSetError) as caught:
        _one(op)
    message = str(caught.value)
    assert message.startswith("[OFFICE_OP_INVALID] ops[0]: ")
    assert fragment in message
    assert message.endswith("Nothing was written.")


REVISION = {
    "key": "rev0",
    "revision_kind": "ins",
    "author": "Bob",
    "date": None,
    "paragraph_id": "p0",
}


def test_tracked_default_is_off_and_tracked_is_stamped_with_agent_author() -> None:
    assert DOCX_AGENT_TRACKED_BY_DEFAULT is False
    base = {"kind": "docx_replace_paragraph_text", "paragraph_id": "p1", "text": "x"}
    assert "tracked" not in _one(base)
    assert "tracked" not in _one({**base, "tracked": False})
    expected = {"author": DOCX_AGENT_REVISION_AUTHOR}
    assert _one({**base, "tracked": {}})["tracked"] == expected
    assert _one({**base, "tracked": True})["tracked"] == expected
    forged = _one({**base, "tracked": {"author": "Alice", "date": "2020-01-01T00:00:00Z"}})
    assert forged["tracked"] == expected
    assert _one(base, tracked_default=True)["tracked"] == expected
    _invalid({**base, "tracked": "yes"}, "tracked must be an object")
    _invalid({"kind": "docx_replace_paragraph_text", "text": "x"}, "paragraph_id is required")
    _invalid({"kind": "docx_replace_paragraph_text", "paragraph_id": "p1"}, "text must be a string")


@pytest.mark.parametrize("kind", ["docx_accept_revision", "docx_reject_revision"])
def test_single_revision_ops_copy_inspect_fields(kind: str) -> None:
    op = _one({"kind": kind, **REVISION, "id": 7, "runIds": ["r1"], "moveName": "m"})
    assert op == {
        "kind": kind,
        "key": "rev0",
        "revision_kind": "ins",
        "author": "Bob",
        "date": None,
        "id": "7",
        "move_name": "m",
        "paragraph_id": "p0",
        "run_ids": ["r1"],
    }
    # 照抄 inspect 的 camelCase 定位字段也认。
    camel = _one({"kind": kind, "key": "k", "revisionKind": "rowDel", "author": "", "date": "d", "rowId": "t0r1"})
    assert camel["revision_kind"] == "rowDel" and camel["row_id"] == "t0r1"
    assert _one({**{"kind": kind}, **REVISION, "paragraph_id": None, "section_index": 0})["section_index"] == 0


def test_single_revision_ops_reject_missing_or_bad_fields() -> None:
    kind = "docx_accept_revision"
    _invalid({"kind": kind, **REVISION, "revision_kind": "insert"}, "revision_kind must be")
    no_date = {k: v for k, v in REVISION.items() if k != "date"}
    _invalid({"kind": kind, **no_date}, "date is required")
    _invalid({"kind": kind, **REVISION, "date": 5}, "date is required")
    _invalid({"kind": kind, **REVISION, "author": None}, "author must be")
    _invalid({"kind": kind, **REVISION, "paragraph_id": None}, "at least one position field")
    _invalid({"kind": kind, **REVISION, "key": ""}, "key is required")
    _invalid({"kind": kind, **REVISION, "section_index": "0"}, "section_index must be an integer")
    _invalid({"kind": kind, **REVISION, "run_ids": "r1"}, "run_ids must be a list")


@pytest.mark.parametrize("kind", [OP_ACCEPT_ALL_REVISIONS, OP_REJECT_ALL_REVISIONS])
def test_all_revision_ops_take_optional_authors(kind: str) -> None:
    assert _one({"kind": kind}) == {"kind": kind}
    assert _one({"kind": kind, "authors": ["Bob"]}) == {"kind": kind, "authors": ["Bob"]}
    _invalid({"kind": kind, "authors": []}, "authors must be a non-empty list")
    _invalid({"kind": kind, "authors": "Bob"}, "authors must be a non-empty list")


def test_comment_ops_force_agent_author_and_drop_initials_and_date() -> None:
    added = _one(
        {
            "kind": "docx_add_comment",
            "paragraphId": "p2",
            "start": 0,
            "end": 3,
            "text": "check",
            "author": "Alice",
            "initials": "A",
            "date": "2020-01-01T00:00:00Z",
        }
    )
    assert added == {
        "kind": "docx_add_comment",
        "paragraph_id": "p2",
        "text": "check",
        "author": DOCX_AGENT_REVISION_AUTHOR,
        "start": 0,
        "end": 3,
    }
    whole = _one({"kind": "docx_add_comment", "paragraph_id": "p2", "text": "all"})
    assert "start" not in whole and "end" not in whole
    reply = _one({"kind": "docx_reply_comment", "parentId": 3, "text": "re", "author": "X", "initials": "X"})
    assert reply == {"kind": "docx_reply_comment", "parent_id": "3", "text": "re", "author": DOCX_AGENT_REVISION_AUTHOR}
    _invalid({"kind": "docx_add_comment", "paragraph_id": "p2", "text": "  "}, "text must be a non-empty string")
    _invalid({"kind": "docx_add_comment", "paragraph_id": "p2", "text": "x", "start": 4, "end": 1}, "start must not")
    _invalid({"kind": "docx_add_comment", "paragraph_id": "p2", "text": "x", "start": -1}, "non-negative integer")
    _invalid({"kind": "docx_reply_comment", "text": "x"}, "parent_id is required")


def test_update_done_delete_comment_ops() -> None:
    assert _one({"kind": "docx_update_comment", "commentId": 4, "text": ""}) == {
        "kind": "docx_update_comment",
        "comment_id": "4",
        "text": "",
    }
    assert _one({"kind": "docx_set_comment_done", "comment_id": "4", "done": True})["done"] is True
    _invalid({"kind": "docx_set_comment_done", "comment_id": "4", "done": "yes"}, "done must be true or false")
    assert _one({"kind": OP_DELETE_COMMENT, "comment_id": "4", "author": "x"}) == {
        "kind": OP_DELETE_COMMENT,
        "comment_id": "4",
    }
    _invalid({"kind": OP_DELETE_COMMENT, "comment_id": True}, "comment_id is required")


def test_batch_level_validation_and_passthrough() -> None:
    with pytest.raises(DocxChangeSetError, match="doc_kind"):
        normalize_docx_change_set({"doc_kind": "pptx", "ops": []})
    with pytest.raises(DocxChangeSetError, match="ops must be a list"):
        normalize_docx_change_set({"doc_kind": "docx", "ops": {}})
    _invalid({"text": "x"}, "kind is required")
    with pytest.raises(DocxChangeSetError, match=r"ops\[1\]: each op must be an object"):
        normalize_docx_change_set({"ops": [{"kind": OP_DELETE_COMMENT, "comment_id": "1"}, "bad"]})
    # 不认识的 kind 原样交给宿主，由宿主 / worker 报 OFFICE_OP_UNSUPPORTED。
    assert _one({"kind": "docx_future_op", "x": 1}) == {"kind": "docx_future_op", "x": 1}
    original = {"ops": [{"kind": "docx_add_comment", "paragraph_id": "p0", "text": "x", "author": "A"}]}
    normalize_docx_change_set(original)
    assert original["ops"][0]["author"] == "A"


def test_ops_requiring_approval_dedups_in_first_seen_order() -> None:
    change_set = {
        "ops": [
            {"kind": OP_DELETE_COMMENT, "comment_id": "1"},
            {"kind": "docx_add_comment"},
            {"kind": OP_ACCEPT_ALL_REVISIONS},
            {"kind": OP_DELETE_COMMENT, "comment_id": "2"},
            "junk",
        ]
    }
    assert ops_requiring_approval(change_set) == [OP_DELETE_COMMENT, OP_ACCEPT_ALL_REVISIONS]
    assert ops_requiring_approval({"ops": None}) == []


def test_docx_call_requires_approval_reads_both_tool_shapes() -> None:
    risky = {"doc_kind": "docx", "ops": [{"kind": OP_REJECT_ALL_REVISIONS}]}
    plain = {"doc_kind": "docx", "ops": [{"kind": "docx_add_comment"}]}
    assert docx_call_requires_approval("office", {"action": "apply_changes", "kind": "docx", "change_set": risky})
    assert not docx_call_requires_approval("office", {"action": "apply_changes", "kind": "docx", "change_set": plain})
    assert not docx_call_requires_approval("office", {"action": "apply_changes", "kind": "pptx", "change_set": risky})
    assert not docx_call_requires_approval("office", {"action": "inspect_layout", "change_set": risky})
    assert docx_call_requires_approval("office_docx", {"action": "apply_changes", "change_set_json": json.dumps(risky)})
    assert not docx_call_requires_approval("office_docx", {"action": "apply_changes", "change_set_json": "{bad"})
    assert not docx_call_requires_approval("office_pptx", {"action": "apply_changes", "change_set": risky})
    assert not docx_call_requires_approval("office", None)
