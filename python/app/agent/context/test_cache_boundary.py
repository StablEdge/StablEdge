from __future__ import annotations

from app.agent.context.cache_boundary import (
    BoundaryReason,
    CacheBoundaryCoordinator,
    build_cache_snapshot,
    history_prefix_drifted,
    instruction_snapshot_fingerprint,
    rebase_cache_decision,
)
from app.primitives.messages import AIMessage, HumanMessage
from app.primitives.tools import StructuredTool


def _tool(name: str = "read") -> StructuredTool:
    async def noop(path: str = "") -> str:
        return path

    return StructuredTool.from_function(coroutine=noop, name=name, description=name)


def _snapshot(**overrides):
    values = {
        "system_content": "system",
        "tools": [_tool()],
        "messages": [HumanMessage(content="hello")],
        "model_key": "model-a",
        "request_options": {"thinking": "disabled"},
        "scope_fingerprint": "sha256:scope",
        "instruction_fingerprint": instruction_snapshot_fingerprint(
            project_instructions_fingerprint="sha256:agents",
            global_memory="memory",
        ),
        "mode_signature": "agent:lite",
        "model_config_fingerprint": "sha256:models",
    }
    values.update(overrides)
    return build_cache_snapshot(**values)


def test_identical_snapshot_does_not_increment_epoch() -> None:
    snapshot = _snapshot()
    decision = CacheBoundaryCoordinator().decide(
        namespace="thread-1",
        current_epoch=7,
        previous_snapshot=snapshot,
        current_snapshot=snapshot,
    )

    assert decision.final_epoch == 7
    assert not decision.boundary_changed
    assert not decision.epoch_incremented


def test_skill_metrics_flow_through_context_meta_and_snapshot_roundtrip() -> None:
    snapshot = _snapshot(
        skill_system_chars=120,
        skill_tool_message_chars=80,
        duplicate_skill_count=1,
    )

    meta = snapshot.context_meta()
    restored = type(snapshot).from_dict(snapshot.to_dict())

    assert meta["skill_system_chars"] == 120
    assert meta["skill_tool_message_chars"] == 80
    assert meta["duplicate_skill_count"] == 1
    assert restored == snapshot


def test_snapshot_roundtrip_tolerates_invalid_legacy_counter_values() -> None:
    raw = _snapshot().to_dict()
    raw.update(
        {
            "message_count": "broken",
            "tool_round_count": None,
            "skill_system_chars": {},
            "skill_tool_message_chars": float("inf"),
            "duplicate_skill_count": -3,
        }
    )

    restored = type(_snapshot()).from_dict(raw)

    assert restored is not None
    assert restored.message_count == 0
    assert restored.tool_round_count == 0
    assert restored.skill_system_chars == 0
    assert restored.skill_tool_message_chars == 0
    assert restored.duplicate_skill_count == 0


def test_multiple_changes_coalesce_into_one_increment() -> None:
    previous = _snapshot()
    current = _snapshot(
        system_content="new-system",
        model_key="model-b",
        scope_fingerprint="sha256:new-scope",
    )
    decision = CacheBoundaryCoordinator().decide(
        namespace="thread-1",
        current_epoch=7,
        previous_snapshot=previous,
        current_snapshot=current,
        history_rewritten=True,
    )

    assert decision.final_epoch == 8
    assert decision.epoch_incremented
    assert set(decision.boundary_reasons) >= {
        BoundaryReason.SYSTEM_CHANGED,
        BoundaryReason.MODEL_CHANGED,
        BoundaryReason.SCOPE_CHANGED,
        BoundaryReason.HISTORY_REWRITTEN,
    }


def test_normal_append_only_history_does_not_increment() -> None:
    previous = _snapshot()
    current = _snapshot(messages=[HumanMessage(content="hello"), HumanMessage(content="next")])
    decision = CacheBoundaryCoordinator().decide(
        namespace="thread-1",
        current_epoch=3,
        previous_snapshot=previous,
        current_snapshot=current,
    )

    assert previous.history_prefix_fingerprint != current.history_prefix_fingerprint
    assert decision.final_epoch == 3
    assert not decision.boundary_changed


def test_appending_to_registered_prefix_is_not_drift() -> None:
    previous = _snapshot()
    messages = [HumanMessage(content="hello"), HumanMessage(content="next")]

    assert not history_prefix_drifted(previous, messages)
    assert not history_prefix_drifted(previous.to_dict(), messages)


def test_rewriting_a_registered_message_is_drift() -> None:
    previous = _snapshot(messages=[HumanMessage(content="hello"), AIMessage(content="answer")])
    # 已登记的第 2 条正文被改写：前端从 segment 重建历史时把正文挪位就是这个形状。
    messages = [
        HumanMessage(content="hello"),
        AIMessage(content=""),
        HumanMessage(content="next"),
    ]

    assert history_prefix_drifted(previous, messages)


def test_shrinking_below_registered_prefix_is_drift() -> None:
    previous = _snapshot(messages=[HumanMessage(content="hello"), AIMessage(content="answer")])

    assert history_prefix_drifted(previous, [HumanMessage(content="hello")])


def test_missing_or_empty_previous_snapshot_never_reports_drift() -> None:
    assert not history_prefix_drifted(None, [HumanMessage(content="hello")])
    assert not history_prefix_drifted({"message_count": 3}, [HumanMessage(content="hello")])


def test_prefix_drift_rotates_epoch_with_its_own_reason() -> None:
    snapshot = _snapshot()
    decision = CacheBoundaryCoordinator().decide(
        namespace="thread-1",
        current_epoch=3,
        previous_snapshot=snapshot,
        current_snapshot=snapshot,
        history_prefix_drift=True,
    )

    assert decision.final_epoch == 4
    assert decision.boundary_reasons == (BoundaryReason.HISTORY_PREFIX_DRIFT,)


def test_rebase_advances_one_epoch_and_keeps_the_same_payload() -> None:
    decision = CacheBoundaryCoordinator().decide(
        namespace="thread-1",
        current_epoch=5,
        previous_snapshot=_snapshot(),
        current_snapshot=_snapshot(),
    )
    rebased = rebase_cache_decision(decision)

    # CAS 期望值必须是被拒那次已持久化的 epoch，否则 Host 提交会自撞。
    assert rebased.previous_epoch == decision.final_epoch
    assert rebased.final_epoch == decision.final_epoch + 1
    assert rebased.epoch_incremented
    assert rebased.cache_snapshot == decision.cache_snapshot
    assert BoundaryReason.CACHE_CONFLICT_REBASE in rebased.boundary_reasons
    assert rebased.context_meta["cache_boundary_reasons"] == list(rebased.boundary_reasons)


def test_preflight_already_applied_suppresses_only_current_decision_increment() -> None:
    previous = _snapshot()
    current = _snapshot(system_content="new-system")
    first = CacheBoundaryCoordinator().decide(
        namespace="thread-1",
        current_epoch=4,
        previous_snapshot=previous,
        current_snapshot=current,
        preflight_reasons=["mode_signature_changed"],
        preflight_already_applied=True,
    )
    later = CacheBoundaryCoordinator().decide(
        namespace="thread-1",
        current_epoch=first.final_epoch,
        previous_snapshot=first.cache_snapshot,
        current_snapshot=_snapshot(system_content="third-system"),
    )

    assert first.final_epoch == 4
    assert first.previous_epoch == 3
    assert later.final_epoch == 5
