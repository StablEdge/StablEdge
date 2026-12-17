from __future__ import annotations

import pytest

from app.api.agent.contracts import MessageRequest
from app.config import AppConfig
from app.llm.proxy.context import (
    child_conversation_id,
    current_cache_epoch,
    current_cache_metadata_capability,
    current_context_meta,
    current_conversation_id,
    current_quota_request_id,
    current_request_purpose,
    reset_llm_request_context,
    set_llm_request_context,
)
from app.llm.proxy.request import _build_request_payload
from app.primitives.messages import HumanMessage


def test_message_request_cache_epoch_defaults_to_one() -> None:
    request = MessageRequest(thread_id="thread", content="hello", model_key="test-model")
    assert request.cache_epoch == 1
    assert request.previous_structure_fingerprint == ""
    assert request.previous_scope_fingerprint == ""


def test_cache_metadata_capability_defaults_on_and_supports_legacy_disable(monkeypatch) -> None:
    monkeypatch.delenv("AGENT_LLM_CACHE_METADATA_ENABLED", raising=False)
    assert AppConfig(_env_file=None).llm_cache_metadata_enabled is True
    monkeypatch.setenv("AGENT_LLM_CACHE_METADATA_ENABLED", "false")
    assert AppConfig(_env_file=None).llm_cache_metadata_enabled is False


def test_child_conversation_namespace_is_stable_per_worker_and_isolated_between_workers() -> None:
    first = child_conversation_id("parent", "subagent", "worker-1")
    assert first == "parent:subagent:worker-1"
    assert child_conversation_id("parent", "subagent", "worker-1") == first
    assert child_conversation_id("parent", "subagent", "worker-2") != first


def test_default_payload_wire_does_not_add_cache_fields() -> None:
    payload = _build_request_payload("test-model", [HumanMessage(content="secret")], {}, None)
    assert "cache_epoch" not in payload
    assert "context_meta" not in payload
    assert payload["extra"]["prompt_cache_ttl"] == "1h"


@pytest.mark.parametrize("model_key", ["", "auto"])
def test_payload_rejects_non_concrete_model_before_transport(model_key: str) -> None:
    with pytest.raises(ValueError, match="concrete model key"):
        _build_request_payload(model_key, [HumanMessage(content="secret")], {}, None)


@pytest.mark.parametrize(
    "model_key",
    ["claude-opus-5-gandashi-mtk", "anthropic/claude-sonnet-4-6"],
)
def test_claude_payload_explicitly_uses_one_hour_prompt_cache_ttl(
    model_key: str,
    monkeypatch,
) -> None:
    from app.config import config

    monkeypatch.setattr(config, "prompt_cache_ttl", "1h")
    payload = _build_request_payload(model_key, [HumanMessage(content="hello")], {}, None)
    assert payload["extra"]["prompt_cache_ttl"] == "1h"


def test_claude_payload_uses_selected_five_minute_prompt_cache_ttl(monkeypatch) -> None:
    from app.config import config

    monkeypatch.setattr(config, "prompt_cache_ttl", "5m")
    payload = _build_request_payload(
        "claude-opus-5",
        [HumanMessage(content="hello")],
        {},
        None,
    )
    assert payload["extra"]["prompt_cache_ttl"] == "5m"


def test_non_claude_payload_carries_valid_ttl_for_dab_to_ignore() -> None:
    payload = _build_request_payload("gpt-5", [HumanMessage(content="hello")], {}, None)
    assert payload["extra"]["prompt_cache_ttl"] == "1h"


def test_explicit_capability_adds_only_supplied_hashes_and_counts() -> None:
    capability_token = current_cache_metadata_capability.set(True)
    epoch_token = current_cache_epoch.set(4)
    meta_token = current_context_meta.set(
        {
            "system_fingerprint": "sha256:abc",
            "tools_fingerprint": "sha256:tools",
            "history_prefix_fingerprint": "sha256:history",
            "model_fingerprint": "sha256:model",
            "request_options_fingerprint": "sha256:options",
            "scope_fingerprint": "sha256:scope",
            "instruction_snapshot_fingerprint": "sha256:instructions",
            "mode_signature": "agent:lite",
            "structure_fingerprint": "sha256:structure",
            "message_count": 3,
            "tool_round_count": 1,
            "skill_system_chars": 120,
            "skill_tool_message_chars": 80,
            "duplicate_skill_count": 1,
        }
    )
    try:
        payload = _build_request_payload("test-model", [HumanMessage(content="secret")], {}, None)
    finally:
        current_context_meta.reset(meta_token)
        current_cache_epoch.reset(epoch_token)
        current_cache_metadata_capability.reset(capability_token)

    assert payload["cache_epoch"] == 4
    assert payload["context_meta"] == {
        "system_fingerprint": "sha256:abc",
        "tools_fingerprint": "sha256:tools",
        "history_prefix_fingerprint": "sha256:history",
        "model_fingerprint": "sha256:model",
        "request_options_fingerprint": "sha256:options",
        "scope_fingerprint": "sha256:scope",
        "instruction_snapshot_fingerprint": "sha256:instructions",
        "mode_signature": "agent:lite",
        "structure_fingerprint": "sha256:structure",
        "message_count": 3,
        "tool_round_count": 1,
        "skill_system_chars": 120,
        "skill_tool_message_chars": 80,
        "duplicate_skill_count": 1,
    }
    assert "secret" not in str(payload["context_meta"])


def test_capability_rejects_calls_that_bypass_coordinator() -> None:
    capability_token = current_cache_metadata_capability.set(True)
    try:
        with pytest.raises(RuntimeError, match="bypassed CacheBoundaryCoordinator"):
            _build_request_payload("test-model", [HumanMessage(content="secret")], {}, None)
    finally:
        current_cache_metadata_capability.reset(capability_token)


_FULL_META = {
    "system_fingerprint": "s",
    "tools_fingerprint": "t",
    "history_prefix_fingerprint": "h",
    "model_fingerprint": "m",
    "request_options_fingerprint": "o",
    "scope_fingerprint": "sc",
    "instruction_snapshot_fingerprint": "i",
    "mode_signature": "agent:lite",
    "structure_fingerprint": "st",
}


def _affinity_payload(*, conversation_id: str, epoch: int) -> dict:
    tokens = set_llm_request_context(
        conversation_id="child",
        quota_request_id=None,
        cache_epoch=1,
        capability=True,
        cache_affinity=("parent", 3),
    )
    conv_token = current_conversation_id.set(conversation_id)
    epoch_token = current_cache_epoch.set(epoch)
    meta_token = current_context_meta.set(dict(_FULL_META))
    try:
        return _build_request_payload("test-model", [HumanMessage(content="x")], {}, None)
    finally:
        current_context_meta.reset(meta_token)
        current_cache_epoch.reset(epoch_token)
        current_conversation_id.reset(conv_token)
        reset_llm_request_context(tokens)


def test_forked_thread_borrows_parent_cache_affinity_at_inherited_epoch() -> None:
    payload = _affinity_payload(conversation_id="child", epoch=1)
    assert payload["cache_affinity"] == {"conversation_id": "parent", "cache_epoch": 3}


def test_cache_affinity_dropped_after_epoch_advances() -> None:
    assert "cache_affinity" not in _affinity_payload(conversation_id="child", epoch=2)


def test_cache_affinity_not_leaked_to_child_worker_namespaces() -> None:
    payload = _affinity_payload(conversation_id="child:subagent:w1", epoch=1)
    assert "cache_affinity" not in payload


def test_message_request_accepts_host_cache_affinity() -> None:
    request = MessageRequest(
        thread_id="child",
        content="hi",
        model_key="test-model",
        cache_affinity={"conversation_id": "parent", "cache_epoch": 3},
    )
    assert request.cache_affinity is not None
    assert request.cache_affinity.conversation_id == "parent"


def test_request_context_reset_prevents_cross_request_leak() -> None:
    purpose_token = current_request_purpose.set("stale-purpose")
    tokens = set_llm_request_context(
        conversation_id="thread-a",
        quota_request_id="quota-a",
        cache_epoch=9,
        capability=True,
    )
    assert current_conversation_id.get() == "thread-a"
    assert current_quota_request_id.get() == "quota-a"
    assert current_cache_epoch.get() == 9
    assert current_request_purpose.get() is None
    reset_llm_request_context(tokens)

    assert current_conversation_id.get() is None
    assert current_quota_request_id.get() is None
    assert current_cache_epoch.get() == 1
    assert current_context_meta.get() is None
    assert current_cache_metadata_capability.get() is False
    assert current_request_purpose.get() == "stale-purpose"
    current_request_purpose.reset(purpose_token)
