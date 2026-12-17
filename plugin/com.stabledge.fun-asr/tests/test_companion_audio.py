from __future__ import annotations

import importlib.util
import sys
from pathlib import Path


COMPANION_PATH = (
    Path(__file__).parents[1]
    / "payload"
    / "resources"
    / "companion"
    / "stabledge_funasr_api.py"
)
SPEC = importlib.util.spec_from_file_location("stabledge_funasr_api", COMPANION_PATH)
assert SPEC and SPEC.loader
COMPANION = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = COMPANION
SPEC.loader.exec_module(COMPANION)


def test_prefers_one_second_silence_and_removes_gap() -> None:
    ranges = COMPANION._plan_chunk_ranges(
        total_samples=18_000,
        sample_rate=100,
        silence_ranges=[(5_800, 6_000), (11_800, 12_000)],
    )

    assert ranges == [(0, 5_800), (6_000, 11_800), (12_000, 18_000)]
    assert all(end - start <= 6_000 for start, end in ranges)


def test_balances_forced_chunks_without_tiny_tail() -> None:
    ranges = COMPANION._plan_chunk_ranges(
        total_samples=12_001,
        sample_rate=100,
        silence_ranges=[],
    )

    durations = [end - start for start, end in ranges]
    assert len(ranges) == 3
    assert max(durations) <= 6_000
    assert min(durations) >= 4_000
    assert ranges[0][0] == 0
    assert ranges[-1][1] == 12_001


def test_ignores_silence_that_would_leave_tiny_tail() -> None:
    ranges = COMPANION._plan_chunk_ranges(
        total_samples=12_100,
        sample_rate=100,
        silence_ranges=[(11_700, 11_900)],
    )

    assert all(end - start <= 6_000 for start, end in ranges)
    assert all(end - start >= 500 for start, end in ranges)


def test_merges_non_empty_transcripts_in_order() -> None:
    assert COMPANION._merge_transcripts([" 第一段 ", "", "第二段"]) == "第一段\n第二段"
