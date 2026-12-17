"""与真实 office-worker 往返：inspect 压缩摘要里的字段足以组装 op；sidecar 规范化后的 ChangeSet worker 能执行，
作者落成 Agent 修订人。node 或 office-worker 依赖缺失时跳过。"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

from app.office_docx.constants import (
    DOCX_AGENT_REVISION_AUTHOR,
    DOCX_INSPECT_MAX_COMMENTS,
    DOCX_INSPECT_MAX_REVISIONS,
)
from app.office_docx.review_ops import normalize_docx_change_set
from app.office_docx.review_summary import compact_docx_inspect

REPO_ROOT = Path(__file__).resolve().parents[3]
WORKER_DIR = REPO_ROOT / "office-worker"
SCRIPT = Path(__file__).with_name("testdata") / "docx_roundtrip.mjs"
NODE = shutil.which("node")
NODE_TIMEOUT_SECONDS = 60

pytestmark = pytest.mark.skipif(
    NODE is None or not (WORKER_DIR / "node_modules" / "jszip").exists(),
    reason="node or office-worker/node_modules not available",
)


def _node(mode: str, payload: dict[str, Any]) -> dict[str, Any]:
    done = subprocess.run(
        [str(NODE), str(SCRIPT), str(WORKER_DIR), mode],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=NODE_TIMEOUT_SECONDS,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def _size(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False).encode("utf-8"))


def _plain_paragraph(model: dict[str, Any]) -> dict[str, Any]:
    return next(b for b in model["blocks"] if b.get("text") == "Plain closing paragraph.")


def test_compact_inspect_is_much_smaller_and_truncation_is_reported() -> None:
    built = _node("build", {"paragraphs": 100, "comments": 50})
    raw = built["model"]
    compact = compact_docx_inspect(raw)
    summary = compact["reviewSummary"]
    assert summary["revisions"] == {
        "total": 200,
        "shown": DOCX_INSPECT_MAX_REVISIONS,
        "byAuthor": {"Alice": 100, "Bob": 100},
        "byKind": {"ins": 100, "del": 100},
    }
    assert summary["comments"] == {"total": 50, "shown": DOCX_INSPECT_MAX_COMMENTS, "open": 50, "done": 0}
    assert summary["truncated"] is True and "200 revisions" in summary["note"]
    assert len(compact["revisions"]) == DOCX_INSPECT_MAX_REVISIONS
    # blocks 的版式字段不在本期压缩范围内，整体只看变小；批注 / 修订部分有上限，压到一半以下。
    assert _size(compact) < _size(raw)
    review_before = _size(raw["revisions"]) + _size(raw["comments"])
    review_after = _size(compact["revisions"]) + _size(compact["comments"]) + _size(summary)
    assert review_after < review_before * 0.5
    assert all(field not in json.dumps(compact["blocks"]) for field in ('"deletedText"', '"commentIds"'))
    # 不含批注 / 修订的文档：只去掉空字段，不附 reviewSummary。
    plain = _node("build", {"paragraphs": 0, "comments": 0})["model"]
    assert "reviewSummary" not in compact_docx_inspect(plain)


def test_ops_built_from_the_compact_summary_apply_with_agent_identity() -> None:
    built = _node("build", {"paragraphs": 3, "comments": 2})
    compact = compact_docx_inspect(built["model"])
    bob = next(r for r in compact["revisions"] if r["author"] == "Bob")
    closing = _plain_paragraph(compact)
    # 模型照抄摘要条目（camelCase 定位字段）组 op，并试图冒充作者；sidecar 规范化后交给 worker。
    agent_ops = normalize_docx_change_set(
        {
            "doc_kind": "docx",
            "ops": [
                {
                    "kind": "docx_reject_revision",
                    "key": bob["key"],
                    "revisionKind": bob["kind"],
                    "author": bob["author"],
                    "date": bob["date"],
                    "paragraphId": bob["paragraphId"],
                },
                {"kind": "docx_add_comment", "paragraph_id": closing["id"], "text": "Agent note", "author": "Alice"},
                {
                    "kind": "docx_replace_paragraph_text",
                    "paragraph_id": closing["id"],
                    "text": "Plain closing paragraph, revised.",
                    "tracked": {"author": "Mallory"},
                },
            ],
        }
    )
    after = compact_docx_inspect(_node("apply", {"base64": built["base64"], "change_set": agent_ops})["model"])
    keys = {(r["author"], r["kind"], r.get("paragraphId")) for r in after["revisions"]}
    assert ("Bob", "del", bob["paragraphId"]) not in keys
    agent_revisions = [r for r in after["revisions"] if r["author"] == DOCX_AGENT_REVISION_AUTHOR]
    assert agent_revisions and all(r["paragraphId"] == closing["id"] for r in agent_revisions)
    new_comment = next(c for c in after["comments"] if c["text"] == "Agent note")
    assert new_comment["author"] == DOCX_AGENT_REVISION_AUTHOR
    assert "Mallory" not in json.dumps(after) and after["reviewSummary"]["comments"]["total"] == 3


def test_approval_gated_ops_apply_once_normalized() -> None:
    built = _node("build", {"paragraphs": 3, "comments": 2})
    first_comment = built["model"]["comments"][0]["id"]
    ops = normalize_docx_change_set(
        {
            "doc_kind": "docx",
            "ops": [
                {"kind": "docx_accept_all_revisions", "authors": ["Alice"]},
                {"kind": "docx_delete_comment", "commentId": int(first_comment)},
            ],
        }
    )
    after = compact_docx_inspect(_node("apply", {"base64": built["base64"], "change_set": ops})["model"])
    assert after["reviewSummary"]["revisions"]["byAuthor"] == {"Bob": 3}
    assert [c["id"] for c in after["comments"]] != [] and first_comment not in [c["id"] for c in after["comments"]]
