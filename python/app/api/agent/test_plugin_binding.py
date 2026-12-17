from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.api.agent.contracts import MessageRequest
from app.api.agent.invocation import prepare_invocation
from app.tools.memory_tools import LongTermMemory

_BINDING = {
    "kind": "surface",
    "instance_id": "instance-1",
    "plugin_id": "plugin-1",
    "plugin_version": "1.0.0",
    "workspace_id": "workspace-1",
    "snapshot_version": 2,
    "skill_name": "update_item",
}

_SECOND_BINDING = {
    "kind": "surface",
    "instance_id": "instance-2",
    "plugin_id": "plugin-2",
    "plugin_version": "2.0.0",
    "workspace_id": "workspace-2",
    "snapshot_version": 5,
    "skill_name": "plugin.plugin-2",
}


@pytest.fixture(autouse=True)
def _isolate_prepare_invocation(monkeypatch):
    class FakeSecurityProxy:
        def __init__(self, _base_url: str):
            pass

        async def read_cache_boundary(self, _thread_id: str):
            return {}

    async def fake_project_instructions(_thread_id: str, **_kwargs):
        return {
            "content": "",
            "fingerprint": "",
            "source_path": "",
            "source_kind": "",
            "byte_count": 0,
        }

    monkeypatch.setattr("app.api.agent.invocation.RustSecurityProxy", FakeSecurityProxy)
    monkeypatch.setattr(
        "app.api.agent.invocation.load_project_instructions",
        fake_project_instructions,
    )


def test_plugin_binding_dto_is_strict_and_forbids_extra_fields() -> None:
    request = MessageRequest(thread_id="thread", content="update", model_key="test-model", plugin_bindings=[_BINDING])
    assert request.plugin_bindings is not None
    assert [b.model_dump() for b in request.plugin_bindings] == [_BINDING]

    with pytest.raises(ValidationError):
        MessageRequest(
            thread_id="thread",
            content="update",
            model_key="test-model",
            plugin_bindings=[{**_BINDING, "instance": "forged"}],
        )
    with pytest.raises(ValidationError):
        MessageRequest(
            thread_id="thread",
            content="update",
            model_key="test-model",
            plugin_bindings=[{**_BINDING, "snapshot_version": "2"}],
        )


def test_activation_binding_requires_host_identity_shape() -> None:
    activation = {
        "kind": "activation",
        "instance_id": "activation:plugin.background",
        "plugin_id": "plugin.background",
        "plugin_version": "1.0.0",
        "workspace_id": None,
        "snapshot_version": None,
        "skill_name": "plugin.plugin.background",
    }
    request = MessageRequest(
        thread_id="thread",
        content="sync",
        model_key="test-model",
        plugin_bindings=[activation],
    )
    assert request.plugin_bindings is not None
    assert request.plugin_bindings[0].model_dump() == activation

    with pytest.raises(ValidationError):
        MessageRequest(
            thread_id="thread",
            content="sync",
            model_key="test-model",
            plugin_bindings=[{**activation, "instance_id": "forged"}],
        )


@pytest.mark.asyncio
async def test_prepare_invocation_copies_plugin_bindings_into_state(monkeypatch) -> None:
    async def fake_image_support(*args, **kwargs):
        return [], ""

    async def fake_vision_support(*args, **kwargs):
        return False, {}

    async def fake_memory(thread_id: str) -> LongTermMemory:
        assert thread_id
        return LongTermMemory()

    monkeypatch.setattr("app.api.agent.invocation._resolve_image_support", fake_image_support)
    monkeypatch.setattr("app.api.agent.invocation.resolve_model_vision_support", fake_vision_support)
    monkeypatch.setattr("app.api.agent.invocation.load_long_term_memory", fake_memory)
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="update",
            model_key="test-model",
            plugin_bindings=[_BINDING, _SECOND_BINDING],
        )
    )
    assert invocation.initial_state["plugin_bindings"] == [_BINDING, _SECOND_BINDING]
    assert invocation.initial_state["plugin_guard_retry_count"] == 0
    # 插件 Skill 只由 binding prompt 携带名称，不得提升成 explicit 后注入正文。
    assert invocation.initial_state["explicit_skills"] == []


@pytest.mark.asyncio
async def test_explicit_skills_go_to_the_definition_foot(monkeypatch) -> None:
    async def fake_image_support(*args, **kwargs):
        return [], ""

    async def fake_vision_support(*args, **kwargs):
        return False, {}

    async def fake_memory(thread_id: str) -> LongTermMemory:
        assert thread_id
        return LongTermMemory()

    monkeypatch.setattr("app.api.agent.invocation._resolve_image_support", fake_image_support)
    monkeypatch.setattr("app.api.agent.invocation.resolve_model_vision_support", fake_vision_support)
    monkeypatch.setattr("app.api.agent.invocation.load_long_term_memory", fake_memory)
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="#demo 请处理",
            model_key="test-model",
            explicit_skills=["demo", "demo"],
        )
    )

    assert invocation.initial_state["explicit_skills"] == ["demo"]
    foot = invocation.effective_content.split("<definition-foot>\n", 1)[1]
    assert foot.startswith("requested_skills: ")
    assert '["demo"]' in foot
    assert 'skill(action="load"' in foot
    assert invocation.messages[-1].content == invocation.effective_content


@pytest.mark.asyncio
async def test_prepare_invocation_restores_persisted_cache_baselines(monkeypatch) -> None:
    async def fake_image_support(*args, **kwargs):
        return [], ""

    async def fake_vision_support(*args, **kwargs):
        return False, {}

    async def fake_memory(thread_id: str) -> LongTermMemory:
        assert thread_id
        return LongTermMemory()

    async def fake_scope(previous: str):
        assert previous == "sha256:old-scope"
        return {"scope": "restricted"}, "sha256:new-scope", True

    monkeypatch.setattr("app.api.agent.invocation._resolve_image_support", fake_image_support)
    monkeypatch.setattr("app.api.agent.invocation.resolve_model_vision_support", fake_vision_support)
    monkeypatch.setattr("app.api.agent.invocation.load_long_term_memory", fake_memory)
    monkeypatch.setattr("app.api.agent.invocation.create_scope_snapshot", fake_scope)
    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="update",
            model_key="test-model",
            cache_epoch=5,
            previous_structure_fingerprint="sha256:old-structure",
            previous_scope_fingerprint="sha256:old-scope",
        )
    )

    state = invocation.initial_state
    assert state["cache_epoch"] == 5
    assert state["structure_fingerprint"] == "sha256:old-structure"
    assert state["scope_fingerprint"] == "sha256:new-scope"
    assert state["scope_changed"] is True


@pytest.mark.asyncio
async def test_harness_resume_uses_snapshot_cache_baseline_and_new_epoch(monkeypatch) -> None:
    async def fake_memory(thread_id: str) -> LongTermMemory:
        assert thread_id
        return LongTermMemory()

    async def fake_scope(previous: str):
        assert previous == "sha256:snapshot-scope"
        return {"scope": "current"}, "sha256:snapshot-scope", False

    snapshot = {
        "schema_version": 2,
        "harness_schema_version": 2,
        "harness_protocol_version": 2,
        "thread_id": "thread",
        "plan_id": "plan-1",
        "revision": 7,
        "lifecycle": "active",
        "plan_todos": [
            {
                "id": "todo-1",
                "content": "implement",
                "status": "in_progress",
                "acceptance_criteria": ["works"],
            }
        ],
        "execution_todos": {},
        "task_brief": "brief",
        "current_todo_index": 0,
        "review_feedback": "",
        "review_retry_count": 0,
        "reviewed_tool_results_count": 0,
        "current_todo_checkpoint": None,
        "current_evidence_manifest": None,
        "todo_submissions": {},
        "review_history": {},
        "cache_epoch": 6,
        "structure_fingerprint": "sha256:snapshot-structure",
        "scope_fingerprint": "sha256:snapshot-scope",
        "updated_at": 1.0,
    }

    monkeypatch.setattr("app.api.agent.invocation.load_long_term_memory", fake_memory)
    monkeypatch.setattr("app.api.agent.invocation.create_scope_snapshot", fake_scope)
    monkeypatch.setattr("app.api.agent.invocation.load_active", lambda *_: snapshot)
    monkeypatch.setattr(
        "app.api.agent.invocation.save_state_cas",
        lambda state, **_: {**state, "revision": 8},
    )

    invocation = await prepare_invocation(
        MessageRequest(
            thread_id="thread",
            content="",
            model_key="test-model",
            harness_resume=True,
            harness_plan_id="plan-1",
            harness_revision=7,
            cache_epoch=2,
            previous_structure_fingerprint="sha256:stale-structure",
            previous_scope_fingerprint="sha256:stale-scope",
        )
    )

    state = invocation.initial_state
    assert state["harness_resumed"] is True
    assert state["harness_revision"] == 8
    assert state["cache_epoch"] == 7
    assert state["structure_fingerprint"] == "sha256:snapshot-structure"
    assert state["scope_fingerprint"] == "sha256:snapshot-scope"
    # 续跑是系统生成的消息：没有 body，说明书与进度在 head，恢复说明在 foot；模型看到的值随之推进。
    resume = state["messages"][-1].content
    assert "<definition-body>" not in resume
    assert "\ntask: brief\n" in resume
    assert "\ntodos: <todos(1/1):implement>\n" in resume
    assert (
        "<definition-foot>\nharness:\n  This is the same Complex task restored from the backend's authoritative snapshot"
        in resume
    )
    assert {"task", "todos"} <= set(state["definition_seen"])
