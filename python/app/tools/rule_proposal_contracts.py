from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel

from app.tools.rule_proposal_constants import RULE_PROPOSAL_POLICY_VERSION


class RuleProposalCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["propose"]
    member_id: str | None = Field(
        default=None,
        description="Stable member ID in a Composite workspace; may be omitted for single-member projects.",
    )
    target_path: str = Field(
        default="AGENTS.md",
        description="Rule path relative to the member root; only AGENTS.md or AGENTS.override.md are supported.",
    )
    candidate_content: str = Field(description="Full candidate content of AGENTS.md.")


class RuleProposalRevert(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["revert"]
    proposal_id: str = Field(description="ID of a previously applied proposal to revert.")


RuleProposalRequest = Annotated[
    RuleProposalCreate | RuleProposalRevert,
    Field(discriminator="action"),
]


class RuleProposalInput(RootModel[RuleProposalRequest]):
    root: RuleProposalRequest


class RuleProposalPreview(BaseModel):
    model_config = ConfigDict(extra="forbid")

    proposal_id: str
    status: Literal["pending", "applied", "denied", "expired", "stale", "reverted", "failed"]
    workspace_uuid: str
    member_id: str
    member_name: str
    target_path: str
    source_layer: Literal["workspace"]
    scope_root: str
    target_kind: Literal["agents", "override"]
    target_backend: Literal["local", "remote"]
    before_exists: bool
    before_hash: str
    after_hash: str
    proposal_revision: str
    chain_revision: str
    unified_diff: str
    tracked: bool
    inherited_rules: list[RuleProposalInheritedRule]
    override_impact: bool
    replaces_legacy: list[str]
    created_at_ms: int
    expires_at_ms: int


class RuleProposalInheritedRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    relative_path: str
    source_kind: str
    scope_root: str
    content_hash: str
    deprecated_source: bool


class RuleProposalReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")

    receipt_id: str
    proposal_id: str
    workspace_uuid: str
    member_id: str
    target_path: str
    proposal_revision: str
    chain_revision: str
    before_hash: str
    after_hash: str
    parent_thread_id: str
    tool_call_id: str
    decision: Literal["apply", "deny", "revert"]
    issued_at_ms: int
    expires_at_ms: int
    policy_version: int = RULE_PROPOSAL_POLICY_VERSION


class RuleProposalAttestation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    preview: RuleProposalPreview
    receipt: RuleProposalReceipt
