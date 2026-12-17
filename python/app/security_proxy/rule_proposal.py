from __future__ import annotations

from typing import TYPE_CHECKING, Any

from app.tools.rule_proposal_constants import (
    RULE_PROPOSAL_ROUTE_DECIDE,
    RULE_PROPOSAL_ROUTE_INSPECT,
    RULE_PROPOSAL_ROUTE_PREVIEW,
    RULE_PROPOSAL_ROUTE_TIMEOUT,
    RULE_PROPOSAL_TIMEOUT_SECONDS,
)

if TYPE_CHECKING:
    from app.tools.rule_proposal_contracts import RuleProposalPreview, RuleProposalReceipt


class RuleProposalMixin:
    async def rule_proposal_preview(
        self,
        *,
        thread_id: str,
        tool_call_id: str,
        member_id: str | None,
        target_path: str,
        candidate_content: str,
    ) -> RuleProposalPreview:
        from app.tools.rule_proposal_contracts import RuleProposalPreview

        data = await self._post_json(
            RULE_PROPOSAL_ROUTE_PREVIEW,
            {
                "thread_id": thread_id,
                "tool_call_id": tool_call_id,
                "member_id": member_id,
                "target_path": target_path,
                "candidate_content": candidate_content,
            },
            RULE_PROPOSAL_TIMEOUT_SECONDS,
        )
        return RuleProposalPreview.model_validate(data)

    async def rule_proposal_inspect(self, *, proposal_id: str, thread_id: str) -> RuleProposalPreview:
        from app.tools.rule_proposal_contracts import RuleProposalPreview

        data = await self._post_json(
            RULE_PROPOSAL_ROUTE_INSPECT,
            {"proposal_id": proposal_id, "thread_id": thread_id},
            RULE_PROPOSAL_TIMEOUT_SECONDS,
        )
        return RuleProposalPreview.model_validate(data)

    async def rule_proposal_decide(
        self,
        *,
        proposal_id: str,
        thread_id: str,
        decision: str,
        receipt: RuleProposalReceipt,
    ) -> dict[str, Any]:
        return await self._post_json(
            RULE_PROPOSAL_ROUTE_DECIDE,
            {
                "proposal_id": proposal_id,
                "thread_id": thread_id,
                "decision": decision,
                "receipt": receipt.model_dump(mode="json"),
            },
            RULE_PROPOSAL_TIMEOUT_SECONDS,
        )

    async def rule_proposal_timeout(self, *, proposal_id: str, thread_id: str, tool_call_id: str) -> dict[str, Any]:
        return await self._post_json(
            RULE_PROPOSAL_ROUTE_TIMEOUT,
            {
                "proposal_id": proposal_id,
                "thread_id": thread_id,
                "tool_call_id": tool_call_id,
            },
            RULE_PROPOSAL_TIMEOUT_SECONDS,
        )
