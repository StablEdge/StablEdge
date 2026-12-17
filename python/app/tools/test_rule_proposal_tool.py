from __future__ import annotations

import hashlib
import json
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.tools.file_ops import _rule_proposal_bypass, text_file
from app.tools.rule_proposal_constants import (
    RULE_PROPOSAL_APPROVAL_KIND,
    RULE_PROPOSAL_APPROVAL_SCOPE,
    RULE_PROPOSAL_METADATA_KEY,
)
from app.tools.rule_proposal_contracts import (
    RuleProposalAttestation,
    RuleProposalPreview,
    RuleProposalReceipt,
)
from app.tools.rule_proposal_tool import rule_proposal


def preview() -> RuleProposalPreview:
    return RuleProposalPreview(
        proposal_id="proposal-1",
        status="pending",
        workspace_uuid="workspace-1",
        member_id="member-1",
        member_name="primary",
        target_path="AGENTS.md",
        source_layer="workspace",
        scope_root="",
        target_kind="agents",
        target_backend="local",
        before_exists=True,
        before_hash="sha256:before",
        after_hash="sha256:after",
        proposal_revision="sha256:proposal",
        chain_revision="sha256:chain",
        unified_diff="--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1,1 +1,1 @@\n-old\n+new\n",
        tracked=True,
        inherited_rules=[],
        override_impact=False,
        replaces_legacy=[],
        created_at_ms=1,
        expires_at_ms=999_999_999_999_999,
    )


@pytest.mark.asyncio
async def test_confirmation_uses_host_diff_and_forces_single_call() -> None:
    captured: dict = {}

    async def approve(**kwargs):
        captured.update(kwargs)
        return ApprovalOutcome.APPROVED

    proxy = AsyncMock()
    proxy.rule_proposal_preview.return_value = preview()
    with (
        patch.object(permission_manager, "request_approval_outcome", approve),
        patch("app.agent.nodes.tool_confirm.RustSecurityProxy", return_value=proxy),
    ):
        result = await confirm_before_run(
            "rule_proposal",
            {
                "action": "propose",
                "member_id": "member-1",
                "target_path": "services/api/AGENTS.override.md",
                "candidate_content": "new secret rule",
            },
            "call-1",
            {"thread_id": "thread-1", "agent_safety_confirmation_enabled": False},
            {"configurable": {"thread_id": "thread-1"}},
        )

    assert result.rule_proposal_attestation is not None
    assert captured["allow_session_wide"] is False
    assert captured["turn_wide_allowed"] is False
    assert captured["event_extra"]["approval_scope"] == RULE_PROPOSAL_APPROVAL_SCOPE
    assert captured["event_extra"]["approval_mode"] == "once"
    assert captured["event_extra"]["kind"] == RULE_PROPOSAL_APPROVAL_KIND
    assert captured["tool_input"]["unified_diff"] == preview().unified_diff
    assert "candidate_content" not in captured["tool_input"]
    proxy.rule_proposal_preview.assert_awaited_once_with(
        thread_id="thread-1",
        tool_call_id="call-1",
        member_id="member-1",
        target_path="services/api/AGENTS.override.md",
        candidate_content="new secret rule",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("outcome", "expected_code", "finalizer"),
    [
        (ApprovalOutcome.REJECTED, "RULE_PROPOSAL_REJECTED_BY_USER", "rule_proposal_decide"),
        (ApprovalOutcome.TIMEOUT, "RULE_PROPOSAL_APPROVAL_TIMEOUT", "rule_proposal_timeout"),
    ],
)
async def test_confirmation_reports_distinct_rejection_and_timeout(
    outcome: ApprovalOutcome,
    expected_code: str,
    finalizer: str,
) -> None:
    async def decide(**_kwargs):
        return outcome

    proxy = AsyncMock()
    proxy.rule_proposal_preview.return_value = preview()
    proxy.rule_proposal_decide.return_value = {"status": "denied"}
    proxy.rule_proposal_timeout.return_value = {"status": "expired"}
    with (
        patch.object(permission_manager, "request_approval_outcome", decide),
        patch("app.agent.nodes.tool_confirm.RustSecurityProxy", return_value=proxy),
    ):
        result = await confirm_before_run(
            "rule_proposal",
            {"action": "propose", "candidate_content": "new"},
            "call-1",
            {"thread_id": "thread-1", "agent_safety_confirmation_enabled": False},
            {"configurable": {"thread_id": "thread-1"}},
        )

    assert expected_code in result.blocked_message
    getattr(proxy, finalizer).assert_awaited_once()
    other = proxy.rule_proposal_timeout if finalizer == "rule_proposal_decide" else proxy.rule_proposal_decide
    other.assert_not_awaited()


@pytest.mark.asyncio
async def test_tool_requires_bound_attestation() -> None:
    result = await rule_proposal.ainvoke(
        {"action": "propose", "candidate_content": "new"},
        config={"configurable": {"thread_id": "thread-1"}},
    )
    assert "RULE_PROPOSAL_RECEIPT_INVALID" in result


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        "AGENTS.md",
        "./AGENTS.md",
        r"C:\repo\agents.md",
        "docs/AGENTS.md",
        "docs/agents.md",
        "AGENTS.override.md",
        "services/api/AGENTS.override.md",
        r"C:\repo\AGENTS.OVERRIDE.MD",
    ],
)
async def test_text_file_rejects_rule_write_bypass(path: str) -> None:
    with patch("app.tools.file_ops._proxy") as proxy:
        result = await text_file.ainvoke({"action": "create", "path": path, "content": "rules"})
    assert "RULE_PROPOSAL_BYPASS_DENIED" in result
    proxy.assert_not_called()


@pytest.mark.parametrize(
    "path",
    [
        "agent.md",
        "AGENT.md",
        "agents.md.bak",
        "docs/api/management/agent.md",
        ".stabledge/agent.md",
    ],
)
def test_retired_and_lookalike_names_are_not_rule_files(path: str) -> None:
    assert _rule_proposal_bypass(path) is None


@pytest.mark.asyncio
async def test_tool_forwards_approved_receipt_to_host() -> None:
    approved = preview()
    receipt = RuleProposalReceipt(
        receipt_id="receipt-1",
        proposal_id=approved.proposal_id,
        workspace_uuid=approved.workspace_uuid,
        member_id=approved.member_id,
        target_path=approved.target_path,
        proposal_revision=approved.proposal_revision,
        chain_revision=approved.chain_revision,
        before_hash=approved.before_hash,
        after_hash=approved.after_hash,
        parent_thread_id="thread-1",
        tool_call_id="call-1",
        decision="apply",
        issued_at_ms=1,
        expires_at_ms=approved.expires_at_ms,
    )
    attestation = RuleProposalAttestation(preview=approved, receipt=receipt)
    proxy = AsyncMock()
    proxy.rule_proposal_decide.return_value = {
        "proposal_id": approved.proposal_id,
        "status": "applied",
        "before_hash": approved.before_hash,
        "after_hash": approved.after_hash,
    }
    with patch("app.tools.rule_proposal_tool.RustSecurityProxy", return_value=proxy):
        result = await rule_proposal.ainvoke(
            {"action": "propose", "candidate_content": "new"},
            config={
                "configurable": {"thread_id": "thread-1"},
                "metadata": {RULE_PROPOSAL_METADATA_KEY: attestation.model_dump(mode="json")},
            },
        )
    assert json.loads(result)["status"] == "applied"
    proxy.rule_proposal_decide.assert_awaited_once()


def test_python_hash_matches_shared_vectors() -> None:
    path = Path(__file__).parents[3] / "protocol" / "rule-proposal-v1" / "hash-vectors.json"
    contract = json.loads(path.read_text(encoding="utf-8"))
    assert contract["algorithm"] == "sha256:utf8:v1"
    for vector in contract["vectors"]:
        digest = "sha256:" + hashlib.sha256(vector["content"].encode("utf-8")).hexdigest()
        assert digest == vector["hash"]
