from __future__ import annotations

import json
from pathlib import Path

from app.agent.services.memory_approval import (
    MEMORY_APPROVAL_SUMMARY_CHARS,
    build_memory_attestation,
    memory_approval_display,
    memory_params_sha256,
    validate_memory_attestation,
)
from app.agent.services.memory_write_protocol import is_memory_write
from app.agent.services.unattended_policy import is_tool_allowed_unattended


def test_memory_write_identity_covers_domain_and_legacy_names() -> None:
    assert is_memory_write("memory", {"action": "append"})
    assert is_memory_write("memory_update", {})
    assert is_memory_write("memory_forget", {})
    assert not is_memory_write("memory", {"action": "read"})


def test_attestation_binds_action_thread_and_parameters() -> None:
    tool_input = {"action": "append", "scope": "project", "note": "durable fact"}
    attestation = build_memory_attestation(
        approval_id="thread-1:memory:call-1",
        decision_source="user",
        tool_name="memory",
        tool_input=tool_input,
        parent_thread_id="thread-1",
        tool_call_id="call-1",
    )
    assert (
        validate_memory_attestation(
            attestation.to_dict(),
            tool_name="memory",
            tool_input=tool_input,
            parent_thread_id="thread-1",
        )
        == attestation
    )
    assert (
        validate_memory_attestation(
            attestation.to_dict(),
            tool_name="memory",
            tool_input={**tool_input, "note": "tampered"},
            parent_thread_id="thread-1",
        )
        is None
    )


def test_memory_approval_hash_matches_cross_language_vectors() -> None:
    fixture = Path(__file__).resolve().parents[4] / "protocol" / "recall-v1" / "memory-approval-vectors.json"
    vectors = json.loads(fixture.read_text(encoding="utf-8"))
    for vector in vectors:
        assert memory_params_sha256("memory", vector["tool_input"]) == vector["sha256"], vector["name"]


def test_display_payload_is_bounded_and_does_not_include_full_text() -> None:
    secret = "x" * (MEMORY_APPROVAL_SUMMARY_CHARS + 50)
    payload = memory_approval_display(
        "memory",
        {"action": "append", "scope": "user", "note": secret},
    )

    assert payload["text_chars"] == len(secret)
    assert payload["summary"] == secret[:MEMORY_APPROVAL_SUMMARY_CHARS]
    assert payload["summary_truncated"] is True
    assert secret not in str(payload)


def test_unattended_memory_write_requires_full_profile_even_when_allowlisted() -> None:
    tool_input = {"action": "append", "scope": "user", "note": "fact"}
    assert not is_tool_allowed_unattended(
        "memory",
        "read-only",
        ["memory"],
        tool_input,
    )
    assert is_tool_allowed_unattended("memory", "full", [], tool_input)
