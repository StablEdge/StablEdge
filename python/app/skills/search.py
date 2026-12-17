"""Metadata-only skill search."""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.skills.constants import (
    DEFAULT_SKILL_SEARCH_TOP_K,
    MAX_SKILL_SEARCH_TOP_K,
    SKILL_SEARCH_DESCRIPTION_WEIGHT,
    SKILL_SEARCH_MIN_TOKEN_LEN,
    SKILL_SEARCH_NAME_WEIGHT,
    SKILL_SEARCH_PATH_WEIGHT,
)

if TYPE_CHECKING:
    from app.skills.registry import SkillMetadata


def query_tokens(query: str, split_re) -> list[str]:
    """Split *query* into usable search tokens (length >= min token len)."""
    return [tok for tok in split_re.split(query.lower()) if len(tok) >= SKILL_SEARCH_MIN_TOKEN_LEN]


def _score_skill(skill: SkillMetadata, tokens: list[str]) -> int:
    name = skill.name.lower()
    description = skill.description.lower()
    paths = " ".join(skill.paths or []).lower()
    score = 0
    for token in tokens:
        if token in name:
            score += SKILL_SEARCH_NAME_WEIGHT
        if token in description:
            score += SKILL_SEARCH_DESCRIPTION_WEIGHT
        if paths and token in paths:
            score += SKILL_SEARCH_PATH_WEIGHT
    return score


def search_skill_metadata(skills: list[SkillMetadata], query: str, split_re, top_k: int) -> list[SkillMetadata]:
    tokens = query_tokens(query, split_re)
    if not tokens:
        return []
    limit = max(1, min(top_k or DEFAULT_SKILL_SEARCH_TOP_K, MAX_SKILL_SEARCH_TOP_K))
    scored: list[tuple[int, str, SkillMetadata]] = []
    for skill in skills:
        score = _score_skill(skill, tokens)
        if score > 0:
            scored.append((score, skill.name, skill))
    scored.sort(key=lambda item: (-item[0], item[1]))
    return [skill for _, _, skill in scored[:limit]]
