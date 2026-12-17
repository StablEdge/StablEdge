"""Primary-graph terminal node for independent Hook dispatch."""

from __future__ import annotations

from typing import Any

from app.agent.runtime.run_config import owner_thread_id
from app.agent.services.unattended_policy import (
    META_UNATTENDED,
    META_UNATTENDED_ALLOWED_TOOLS,
    META_UNATTENDED_PROFILE,
)
from app.agent.state import AgentState
from app.hooks.bus import get_shared_hook_event_bus
from app.hooks.events import build_session_finalized_event
from app.hooks.review_service import ReviewRunner, ReviewService
from app.primitives.config import RunnableConfig
from app.skills.registry import SkillRegistry


def make_hook_finalize_node(
    runner: ReviewRunner,
    skill_registry: SkillRegistry | None,
):
    review_service = ReviewService(runner, skill_registry)

    async def hook_finalize(
        state: AgentState,
        config: RunnableConfig,
    ) -> dict[str, Any]:
        if state.get("hook_finalize_attempted"):
            return {
                "hook_finalize_result": "skipped_already_attempted",
            }

        metadata = dict(config.get("metadata", {}) or {})
        thread_id = owner_thread_id(config)
        event = build_session_finalized_event(state, thread_id)
        dispatched = await get_shared_hook_event_bus().emit(event)

        parent_metadata = dict(metadata)
        parent_metadata["parent_thread_id"] = thread_id
        parent_metadata[META_UNATTENDED] = bool(state.get("unattended"))
        parent_metadata[META_UNATTENDED_PROFILE] = state.get("unattended_profile")
        parent_metadata[META_UNATTENDED_ALLOWED_TOOLS] = list(state.get("unattended_allowed_tools") or [])
        parent_config = {**config, "metadata": parent_metadata}

        result_code = "no_evidence"
        for candidate in dispatched.evidence_candidates:
            outcome = await review_service.consume(
                candidate,
                terminal_reason=event.terminal_reason,
                parent_config=parent_config,
            )
            result_code = outcome.code
            if outcome.code == "completed":
                break

        return {
            "hook_finalize_attempted": True,
            "hook_finalize_reason": event.terminal_reason,
            "hook_finalize_result": result_code,
            "hook_run_records": [record.model_dump(mode="json") for record in dispatched.runs],
        }

    return hook_finalize
