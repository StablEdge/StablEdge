"""三处一致：Agent 修订人（宿主 / worker / sidecar）、高风险 op 名单（宿主唯一名单 ↔ sidecar 镜像）、
审批登记路由与工具名（宿主 ↔ sidecar）。"""

from __future__ import annotations

import re
from pathlib import Path

from app.agent.services.tool_protocol import OFFICE_TOOL
from app.office_docx.constants import (
    DOCX_AGENT_REVISION_AUTHOR,
    DOCX_APPROVAL_OP_LABELS,
    DOCX_APPROVAL_REQUIRED_OPS,
    DOCX_REVISION_KINDS,
    ROUTE_DOCX_APPROVAL,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
HOST_OPS = REPO_ROOT / "src-tauri/src/office_worker/docx_review_ops.rs"
HOST_POLICY = REPO_ROOT / "src-tauri/src/security/server/routes/office_agent_policy.rs"
HOST_ROUTE = REPO_ROOT / "src-tauri/src/security/server/routes/office_docx_approval.rs"
HOST_TICKET = REPO_ROOT / "src-tauri/src/security/approval_ticket/office_docx.rs"
HOST_REVISION_KINDS = REPO_ROOT / "src-tauri/src/office_worker/docx_review_types.rs"
WORKER_CONSTANTS = REPO_ROOT / "office-worker/docx-constants.mjs"


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _rust_str_const(source: str, name: str) -> str:
    match = re.search(rf'const {name}: &str = "([^"]*)";', source)
    assert match, name
    return match.group(1)


def test_agent_revision_author_matches_host_and_worker() -> None:
    assert _rust_str_const(_read(HOST_OPS), "DOCX_AGENT_REVISION_AUTHOR") == DOCX_AGENT_REVISION_AUTHOR
    worker = re.search(r'export const AGENT_REVISION_AUTHOR = "([^"]*)";', _read(WORKER_CONSTANTS))
    assert worker and worker.group(1) == DOCX_AGENT_REVISION_AUTHOR


def test_approval_required_ops_mirror_the_single_host_list() -> None:
    block = re.search(r"AGENT_APPROVAL_REQUIRED_DOCX_OPS: &\[&str\] = &\[(.*?)\];", _read(HOST_POLICY), re.S)
    assert block
    host = set(re.findall(r'"([a-z_]+)"', block.group(1)))
    assert host == set(DOCX_APPROVAL_REQUIRED_OPS)
    assert set(DOCX_APPROVAL_OP_LABELS) == set(DOCX_APPROVAL_REQUIRED_OPS)


def test_approval_route_and_tool_segment_match_host() -> None:
    assert _rust_str_const(_read(HOST_ROUTE), "ROUTE_DOCX_APPROVAL") == ROUTE_DOCX_APPROVAL
    assert _rust_str_const(_read(HOST_TICKET), "DOCX_APPROVAL_TOOL") == OFFICE_TOOL


def test_revision_kinds_cover_the_host_enum() -> None:
    source = _read(HOST_REVISION_KINDS)
    enum = re.search(r"pub enum DocxRevisionKind \{(.*?)\n\}", source, re.S)
    assert enum, "DocxRevisionKind"
    variants = re.findall(r"^\s+([A-Z][A-Za-z]+),", enum.group(1), re.M)
    camel = {name[0].lower() + name[1:] for name in variants}
    assert camel == set(DOCX_REVISION_KINDS)
