from __future__ import annotations

import json
import logging
from typing import Any

from pydantic import BaseModel, ValidationError

from app.config import config as app_config
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools.public_errors import public_tool_error
from app.tools.rule_proposal_constants import (
    RULE_PROPOSAL_METADATA_KEY,
    RULE_PROPOSAL_TOOL_NAME,
)
from app.tools.rule_proposal_contracts import (
    RuleProposalAttestation,
    RuleProposalInput,
)

logger = logging.getLogger(__name__)


def _parent_thread_id(config: RunnableConfig) -> str:
    candidates: list[object] = [current_thread_id.get()]
    if isinstance(config, dict):
        metadata = config.get("metadata")
        configurable = config.get("configurable")
        if isinstance(metadata, dict):
            candidates.extend([metadata.get("parent_thread_id"), metadata.get("thread_id")])
        if isinstance(configurable, dict):
            candidates.extend([configurable.get("parent_thread_id"), configurable.get("thread_id")])
    for candidate in candidates:
        value = str(candidate or "").strip()
        if value and not value.startswith(("fork-", "subagent-")):
            return value
    return ""


class RuleProposalTool(BaseTool):
    name: str = RULE_PROPOSAL_TOOL_NAME
    description: str = (
        "Propose a complete replacement for a workspace root or nested AGENTS.md/"
        "AGENTS.override.md using a member-relative target_path and optional stable member_id. "
        "The Host owns scope validation, preview, one-call approval, revision CAS, atomic apply and audit. "
        "Use action='revert' with an applied proposal_id to restore its prior state."
    )
    args_schema: type[BaseModel] = RuleProposalInput

    @property
    def tool_call_schema(self) -> type[BaseModel]:
        return RuleProposalInput

    def _parse_input(self, tool_input: str | dict, tool_call_id: str | None) -> str | dict[str, Any]:
        if isinstance(tool_input, str):
            raise ValueError("rule_proposal requires an object input")
        return RuleProposalInput.model_validate(tool_input).root.model_dump()

    def _run(self, **kwargs: Any) -> str:
        raise NotImplementedError("rule_proposal is async-only")

    async def _arun(
        self,
        action: str,
        config: RunnableConfig = None,  # type: ignore[assignment]
        **kwargs: Any,
    ) -> str:
        thread_id = _parent_thread_id(config)
        if not thread_id:
            return "Error: RULE_PROPOSAL_SCOPE_INVALID: missing parent thread"
        metadata = config.get("metadata") if isinstance(config, dict) else None
        raw = metadata.get(RULE_PROPOSAL_METADATA_KEY) if isinstance(metadata, dict) else None
        try:
            attestation = RuleProposalAttestation.model_validate(raw)
        except ValidationError:
            return "Error: RULE_PROPOSAL_RECEIPT_INVALID: single-call approval required"
        expected_decision = "revert" if action == "revert" else "apply"
        receipt = attestation.receipt
        if (
            receipt.parent_thread_id != thread_id
            or receipt.proposal_id != attestation.preview.proposal_id
            or receipt.workspace_uuid != attestation.preview.workspace_uuid
            or receipt.member_id != attestation.preview.member_id
            or receipt.target_path != attestation.preview.target_path
            or receipt.proposal_revision != attestation.preview.proposal_revision
            or receipt.chain_revision != attestation.preview.chain_revision
            or receipt.before_hash != attestation.preview.before_hash
            or receipt.after_hash != attestation.preview.after_hash
            or receipt.decision != expected_decision
            or (action == "revert" and kwargs.get("proposal_id") != receipt.proposal_id)
        ):
            return "Error: RULE_PROPOSAL_RECEIPT_INVALID: attestation binding mismatch"
        try:
            result = await RustSecurityProxy(app_config.rust_security_url).rule_proposal_decide(
                proposal_id=receipt.proposal_id,
                thread_id=thread_id,
                decision=receipt.decision,
                receipt=receipt,
            )
            return json.dumps(result, ensure_ascii=False)
        except Exception as error:
            logger.exception("rule proposal apply failed")
            return public_tool_error("rule_proposal", error)


rule_proposal = RuleProposalTool()
ALL_RULE_PROPOSAL_TOOLS = [rule_proposal]
