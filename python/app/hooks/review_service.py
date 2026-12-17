"""Independent consumer that turns Hook evidence into an approved review flow."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from app.agent.services.skill_execution_adapters import (
    get_review_profile,
    get_skill_execution_adapter,
)
from app.hooks.contracts import EvidenceCandidate
from app.skills.registry import SkillRegistry

logger = logging.getLogger(__name__)

ReviewRunner = Callable[[str, str, object, dict[str, Any] | None], Awaitable[str]]
REVIEW_TIMEOUT_SECONDS = 45.0


@dataclass(frozen=True, slots=True)
class ReviewOutcome:
    code: str


class ReviewService:
    def __init__(
        self,
        runner: ReviewRunner,
        skill_registry: SkillRegistry | None,
    ) -> None:
        self._runner = runner
        self._skill_registry = skill_registry

    async def consume(
        self,
        candidate: EvidenceCandidate,
        *,
        terminal_reason: str,
        parent_config: dict[str, Any] | None,
    ) -> ReviewOutcome:
        profile = get_review_profile(candidate.kind)
        if profile is None:
            return ReviewOutcome("unsupported_candidate")
        if terminal_reason not in profile.trigger_reasons:
            return ReviewOutcome("not_triggered")
        if self._skill_registry is None:
            return ReviewOutcome("skill_unavailable")

        adapter = get_skill_execution_adapter(profile.skill_name)
        skill = self._skill_registry.get(profile.skill_name)
        if adapter is None or skill is None or not skill.enabled or skill.context != "fork":
            return ReviewOutcome("skill_unavailable")
        body = self._skill_registry.load_instructions(profile.skill_name)
        if not body:
            return ReviewOutcome("skill_unavailable")

        try:
            await asyncio.wait_for(
                self._runner(
                    adapter.skill_name,
                    body,
                    profile.build_execution_context(candidate),
                    parent_config,
                ),
                timeout=REVIEW_TIMEOUT_SECONDS,
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("Review Service failed closed", exc_info=True)
            return ReviewOutcome("failed_closed")
        return ReviewOutcome("completed")
