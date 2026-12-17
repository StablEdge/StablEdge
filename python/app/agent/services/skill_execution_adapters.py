"""Application-owned adapters for Skills requiring trusted execution context."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.agent.services.review_evidence import ReviewEvidence, build_review_evidence
from app.hooks.contracts import EvidenceCandidate

SKILL_EXECUTION_CONTEXT_METADATA_KEY = "skill_execution_context"
PROJECT_LEARNING_REVIEW_SKILL = "project-learning-review"
PROJECT_LEARNING_MEMORY_ACTIONS = frozenset({"read", "search", "get", "append", "update", "forget"})


@dataclass(frozen=True, slots=True)
class SkillExecutionAdapter:
    skill_name: str
    context_label: str
    tool_actions: Mapping[str, frozenset[str]]

    def build_context(
        self,
        messages: Sequence[object],
        tool_results: Sequence[Mapping[str, object]],
    ) -> dict[str, Any] | None:
        evidence = build_review_evidence(messages, tool_results)
        return evidence.model_dump(mode="json") if evidence is not None else None

    def validate_context(self, value: object) -> ReviewEvidence:
        return ReviewEvidence.model_validate(value)


@dataclass(frozen=True, slots=True)
class ReviewProfile:
    candidate_kind: str
    skill_name: str
    trigger_reasons: frozenset[str]

    def build_execution_context(
        self,
        candidate: EvidenceCandidate,
    ) -> dict[str, Any]:
        grouped = {
            category: [item.text for item in candidate.items if item.category == category]
            for category in (
                "user_corrections",
                "repeated_failures",
                "verified_outcomes",
            )
        }
        return ReviewEvidence.model_validate(grouped).model_dump(mode="json")


_ADAPTERS = {
    PROJECT_LEARNING_REVIEW_SKILL: SkillExecutionAdapter(
        skill_name=PROJECT_LEARNING_REVIEW_SKILL,
        context_label="Host-verified review evidence",
        tool_actions={"memory": PROJECT_LEARNING_MEMORY_ACTIONS},
    )
}
_REVIEW_PROFILES = {
    "self-improvement.review-evidence": ReviewProfile(
        candidate_kind="self-improvement.review-evidence",
        skill_name=PROJECT_LEARNING_REVIEW_SKILL,
        trigger_reasons=frozenset(
            {
                "model_recovery_failed",
                "max_iterations",
                "harness_unverified",
                "plugin_guard_blocked",
            }
        ),
    )
}


def get_skill_execution_adapter(
    skill_name: str,
) -> SkillExecutionAdapter | None:
    return _ADAPTERS.get(skill_name)


def get_review_profile(candidate_kind: str) -> ReviewProfile | None:
    return _REVIEW_PROFILES.get(candidate_kind)
