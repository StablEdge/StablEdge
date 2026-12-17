from __future__ import annotations

from app.agent.context.cache_metadata import (
    build_context_meta,
    next_cache_epoch,
    structure_fingerprint,
)
from app.agent.context.compact import CompactResult, compact_done_payload
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage
from app.primitives.tools import StructuredTool


def _tool(value: str = "v1") -> StructuredTool:
    def sample(path: str) -> str:
        return path

    return StructuredTool.from_function(sample, name="read", description=f"read {value}")


def test_context_meta_contains_hashes_and_counts_not_body() -> None:
    meta = build_context_meta(
        system_content="private system text",
        tools=[_tool()],
        messages=[
            HumanMessage(content="private user text"),
            ToolMessage(content="private result", tool_call_id="call-1"),
        ],
        compacted=False,
        structure_fingerprint="sha256:structure",
        scope_fingerprint="sha256:scope",
    )
    assert meta["message_count"] == 2
    assert meta["tool_round_count"] == 1
    assert all(
        str(meta[key]).startswith("sha256:")
        for key in (
            "system_fingerprint",
            "tools_fingerprint",
            "history_prefix_fingerprint",
            "structure_fingerprint",
            "scope_fingerprint",
        )
    )
    assert "private" not in str(meta)


def test_structure_fingerprint_is_stable_and_changes_on_progressive_shape() -> None:
    common = {
        "system_content": "system-a",
        "model_key": "model-a",
        "scope_fingerprint": "sha256:scope",
        "invoked_skills": {},
        "skill_allowed_tools": [],
        "tools": [_tool()],
    }
    initial = structure_fingerprint(**common)
    assert structure_fingerprint(**common) == initial

    changed = structure_fingerprint(
        **{
            **common,
            "invoked_skills": {
                "writer": {
                    "fingerprint": "skill-v2",
                    "loaded_section_ids": ["b", "a"],
                }
            },
        }
    )
    assert changed != initial

    assert structure_fingerprint(**{**common, "system_content": "system-b"}) != initial
    assert structure_fingerprint(**{**common, "model_key": "model-b"}) != initial
    assert structure_fingerprint(**{**common, "scope_fingerprint": "sha256:other"}) != initial
    assert structure_fingerprint(
        **common,
        request_options={"thinking": "disabled"},
    ) != structure_fingerprint(
        **common,
        request_options={"thinking": "enabled", "reasoning_effort": "high"},
    )


def test_compact_payload_carries_final_epoch() -> None:
    payload = compact_done_payload(CompactResult(), cache_epoch=7)
    assert payload["cache_epoch"] == 7


def test_epoch_bumps_once_per_boundary_and_not_again_for_same_shape() -> None:
    assert (
        next_cache_epoch(
            3,
            previous_structure_fingerprint="sha256:old",
            new_structure_fingerprint="sha256:new",
            compact_succeeded=True,
        )
        == 4
    )
    assert (
        next_cache_epoch(
            4,
            previous_structure_fingerprint="sha256:new",
            new_structure_fingerprint="sha256:new",
            compact_succeeded=False,
        )
        == 4
    )
    assert (
        next_cache_epoch(
            4,
            previous_structure_fingerprint="",
            new_structure_fingerprint="sha256:new",
            compact_succeeded=False,
            scope_changed=True,
        )
        == 5
    )


def test_history_fingerprint_uses_wire_thinking_fields() -> None:
    common = {
        "system_content": "system",
        "tools": [],
        "compacted": False,
        "structure_fingerprint": "sha256:structure",
        "scope_fingerprint": "sha256:scope",
    }
    plain = build_context_meta(
        messages=[AIMessage(content="answer")],
        **common,
    )
    thinking = build_context_meta(
        messages=[
            AIMessage(
                content="answer",
                additional_kwargs={
                    "reasoning_content": "private reasoning",
                    "thinking_blocks": [{"type": "thinking", "thinking": "trace"}],
                },
            )
        ],
        **common,
    )
    assert plain["history_prefix_fingerprint"] != thinking["history_prefix_fingerprint"]
    assert "private reasoning" not in str(thinking)


def test_tools_are_order_insensitive_for_structure_and_context_meta() -> None:
    read = _tool("read")
    write = StructuredTool.from_function(
        lambda path: path,
        name="write",
        description="write",
    )
    common = {
        "system_content": "system",
        "model_key": "model-a",
        "scope_fingerprint": "sha256:scope",
        "invoked_skills": {},
        "skill_allowed_tools": [],
    }
    assert structure_fingerprint(tools=[write, read], **common) == structure_fingerprint(
        tools=[read, write],
        **common,
    )
    meta_common = {
        "system_content": "system",
        "messages": [HumanMessage(content="hello")],
        "compacted": False,
        "structure_fingerprint": "sha256:structure",
        "scope_fingerprint": "sha256:scope",
    }
    left = build_context_meta(tools=[write, read], **meta_common)
    right = build_context_meta(tools=[read, write], **meta_common)
    assert left["tools_fingerprint"] == right["tools_fingerprint"]


def test_cross_request_model_skill_system_and_scope_boundaries() -> None:
    base = {
        "system_content": "system-a",
        "model_key": "model-a",
        "scope_fingerprint": "sha256:scope-a",
        "invoked_skills": {},
        "skill_allowed_tools": [],
        "tools": [_tool()],
    }
    previous = structure_fingerprint(**base)
    variants = [
        {**base, "model_key": "model-b"},
        {
            **base,
            "invoked_skills": {
                "writer": {
                    "fingerprint": "skill-v1",
                    "loaded_section_ids": [],
                }
            },
        },
        {**base, "system_content": "system-b"},
        {**base, "scope_fingerprint": "sha256:scope-b"},
    ]
    for variant in variants:
        current = structure_fingerprint(**variant)
        assert (
            next_cache_epoch(
                8,
                previous_structure_fingerprint=previous,
                new_structure_fingerprint=current,
                compact_succeeded=False,
            )
            == 9
        )

    assert (
        next_cache_epoch(
            8,
            previous_structure_fingerprint=previous,
            new_structure_fingerprint=structure_fingerprint(**base),
            compact_succeeded=False,
        )
        == 8
    )
