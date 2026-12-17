"""Bounded host-derived evidence for the project learning review."""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Mapping, Sequence
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.primitives.messages import HumanMessage

REVIEW_EVIDENCE_ITEM_CHARS = 1000
REVIEW_EVIDENCE_TOTAL_CHARS = 12000
_CORRECTION_MARKERS = (
    "不对",
    "不是",
    "错误",
    "错了",
    "纠正",
    "应该",
    "不要",
    "必须",
    "仍然",
    "没有修复",
    "incorrect",
    "wrong",
    "should ",
    "must ",
    "do not ",
)
_VERIFIED_MARKERS = (" passed", "通过", "exit code: 0", "exit_code=0", "success")
_LIFECYCLE_EXCLUDED_TOOLS = frozenset({"memory", "skill"})


class ReviewEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    user_corrections: Annotated[tuple[str, ...], Field(max_length=12)] = ()
    repeated_failures: Annotated[tuple[str, ...], Field(max_length=12)] = ()
    verified_outcomes: Annotated[tuple[str, ...], Field(max_length=12)] = ()

    @field_validator("user_corrections", "repeated_failures", "verified_outcomes")
    @classmethod
    def _bound_items(cls, values: tuple[str, ...]) -> tuple[str, ...]:
        cleaned = tuple(value.strip() for value in values if value.strip())
        if any(len(value) > REVIEW_EVIDENCE_ITEM_CHARS for value in cleaned):
            raise ValueError(f"review evidence items must be at most {REVIEW_EVIDENCE_ITEM_CHARS} characters")
        return cleaned

    @model_validator(mode="after")
    def _bound_total(self) -> ReviewEvidence:
        total = sum(
            len(value)
            for values in (
                self.user_corrections,
                self.repeated_failures,
                self.verified_outcomes,
            )
            for value in values
        )
        if total > REVIEW_EVIDENCE_TOTAL_CHARS:
            raise ValueError(f"review evidence must be at most {REVIEW_EVIDENCE_TOTAL_CHARS} characters")
        if total == 0:
            raise ValueError("review evidence must contain at least one non-empty item")
        return self


def _bounded_text(value: object) -> str:
    if isinstance(value, str):
        text = value
    elif isinstance(value, Sequence) and not isinstance(value, str | bytes | bytearray):
        text = " ".join(
            str(item.get("text") or "") for item in value if isinstance(item, Mapping) and item.get("type") == "text"
        )
    else:
        text = ""
    return " ".join(text.split())[:REVIEW_EVIDENCE_ITEM_CHARS]


def _failure_key(result: Mapping[str, object]) -> tuple[str, str]:
    tool_name = str(result.get("tool_name") or "unknown")
    output = _bounded_text(result.get("output"))
    normalized = re.sub(r"\b[0-9a-f]{8,}\b|\d+", "<n>", output.lower())
    return tool_name, normalized[:240]


def build_review_evidence(
    messages: Sequence[object],
    tool_results: Sequence[Mapping[str, object]],
) -> ReviewEvidence | None:
    """Derive bounded evidence from host-owned state, never model arguments."""
    corrections = tuple(
        text
        for message in messages[-24:]
        if isinstance(message, HumanMessage)
        for text in (_bounded_text(message.content),)
        if text and any(marker in text.lower() for marker in _CORRECTION_MARKERS)
    )[-12:]

    relevant_results = [
        result for result in tool_results if str(result.get("tool_name") or "") not in _LIFECYCLE_EXCLUDED_TOOLS
    ]
    failed = [result for result in relevant_results[-48:] if result.get("success") is False]
    counts = Counter(_failure_key(result) for result in failed)
    repeated_failures = tuple(
        f"{tool_name} repeated {count} times: {summary}"
        for (tool_name, summary), count in counts.items()
        if count >= 2 and summary
    )[-12:]

    verified_outcomes = tuple(
        f"{str(result.get('tool_name') or 'tool')}: {output}"
        for result in relevant_results[-24:]
        if result.get("success") is True
        for output in (_bounded_text(result.get("output")),)
        if output and any(marker in output.lower() for marker in _VERIFIED_MARKERS)
    )[-12:]

    if not (corrections or repeated_failures or verified_outcomes):
        return None
    remaining = REVIEW_EVIDENCE_TOTAL_CHARS

    def fit(values: tuple[str, ...]) -> tuple[str, ...]:
        nonlocal remaining
        fitted: list[str] = []
        for value in values:
            if remaining <= 0:
                break
            clipped = value[: min(REVIEW_EVIDENCE_ITEM_CHARS, remaining)]
            if clipped:
                fitted.append(clipped)
                remaining -= len(clipped)
        return tuple(fitted)

    return ReviewEvidence(
        user_corrections=fit(corrections),
        repeated_failures=fit(repeated_failures),
        verified_outcomes=fit(verified_outcomes),
    )
