from __future__ import annotations

import json

import pytest

from app.agent.context.cache_metadata import fingerprint
from app.agent.context.usage_log import CALL_KIND_PLAN
from app.agent.orchestrator import generate_plan
from app.llm.proxy.context import (
    current_cache_epoch,
    current_conversation_id,
    current_mode_signature,
    current_quota_request_id,
    current_usage_segment_id,
    reset_llm_request_context,
    set_llm_request_context,
)
from app.primitives.messages import AIMessage, HumanMessage
from app.tools.memory_constants import LONG_TERM_MEMORY_CONTEXT_INTRO


class _FakeModel:
    def __init__(self) -> None:
        self.seen_messages = []

    async def ainvoke(self, messages):
        self.seen_messages = messages
        return AIMessage(
            content=json.dumps(
                {
                    "title": "方案",
                    "summary": "摘要",
                    "todos": [{"id": "todo-1", "content": "执行步骤", "status": "pending"}],
                },
                ensure_ascii=False,
            )
        )


class _FakeEngine:
    def __init__(self) -> None:
        self.model = _FakeModel()

    async def get_model(self, _model_id: str):
        return self.model


@pytest.mark.asyncio
async def test_generate_plan_injects_long_term_memory_context():
    engine = _FakeEngine()
    await generate_plan(
        engine,
        messages=[HumanMessage(content="请制定方案")],
        model_config={"planner": "planner-model"},
        original_request="请制定方案",
        long_term_memory="## Project memory\n项目采用 Tauri",
    )

    system_prompt = engine.model.seen_messages[0].content
    assert LONG_TERM_MEMORY_CONTEXT_INTRO in system_prompt
    assert "## Project memory" in system_prompt
    assert "项目采用 Tauri" in system_prompt


@pytest.mark.asyncio
async def test_generate_plan_injects_project_rules_before_memory():
    engine = _FakeEngine()
    await generate_plan(
        engine,
        messages=[HumanMessage(content="请制定方案")],
        model_config={"planner": "planner-model"},
        original_request="请制定方案",
        project_agent_instructions="# Team rule\nUse pytest",
        long_term_memory="## Project memory\n项目采用 Tauri",
    )

    system_prompt = engine.model.seen_messages[0].content
    assert "<project_instructions>" in system_prompt
    assert "Use pytest" in system_prompt
    assert system_prompt.index("<project_instructions>") < system_prompt.index("<long_term_memory>")


class _StrictAppendOnlyModel(_FakeModel):
    def __init__(self) -> None:
        super().__init__()
        self.prefixes: dict[tuple[str, int], list[str]] = {("thread-main", 9): ["main-system", "main-history"]}
        self.calls: list[tuple[str | None, int, str | None]] = []

    async def ainvoke(self, messages):
        namespace = current_conversation_id.get()
        epoch = current_cache_epoch.get()
        quota = current_quota_request_id.get()
        assert namespace is not None
        wire = [str(message.content) for message in messages]
        previous = self.prefixes.get((namespace, epoch), [])
        if previous:
            assert wire[: len(previous)] == previous, "strict append-only prefix violation"
        self.prefixes[(namespace, epoch)] = wire
        self.calls.append((namespace, epoch, quota))
        return await super().ainvoke(messages)


@pytest.mark.asyncio
async def test_plan_turns_use_isolated_append_only_namespaces_and_restore_parent_context(monkeypatch):
    engine = _FakeEngine()
    engine.model = _StrictAppendOnlyModel()
    recorded_calls = []
    monkeypatch.setattr(
        "app.agent.orchestrator.record_call_usage",
        lambda **kwargs: recorded_calls.append(kwargs),
    )
    parent_tokens = set_llm_request_context(
        conversation_id="thread-main",
        quota_request_id="quota-1",
        usage_segment_id="segment-plan",
        mode_signature="plan",
        cache_epoch=9,
        capability=True,
    )
    try:
        for turn_id in ("turn-1", "turn-2"):
            await generate_plan(
                engine,
                messages=[HumanMessage(content=f"plan request {turn_id}")],
                model_config={"planner": "planner-model"},
                original_request=turn_id,
                conversation_id=f"thread-main:plan:{turn_id}",
            )
            assert current_conversation_id.get() == "thread-main"
            assert current_cache_epoch.get() == 9
            assert current_quota_request_id.get() == "quota-1"
            assert current_usage_segment_id.get() == "segment-plan"
            assert current_mode_signature.get() == "plan"
    finally:
        reset_llm_request_context(parent_tokens)

    assert [call[0].split(":cache:")[0] for call in engine.model.calls] == [
        "thread-main:plan:turn-1",
        "thread-main:plan:turn-2",
    ]
    assert all(":cache:" in str(call[0]) for call in engine.model.calls)
    assert all(call[1:] == (1, "quota-1") for call in engine.model.calls)
    assert [call["call_kind"] for call in recorded_calls] == [CALL_KIND_PLAN, CALL_KIND_PLAN]


@pytest.mark.asyncio
async def test_plan_cache_namespace_isolated_by_project_rules_fingerprint():
    engine = _FakeEngine()
    engine.model = _StrictAppendOnlyModel()
    for fingerprint_value in ("sha256:rules-a", "sha256:rules-b"):
        await generate_plan(
            engine,
            messages=[HumanMessage(content="plan request")],
            model_config={"planner": "planner-model"},
            original_request="plan",
            project_agent_instructions="rule",
            project_agent_instructions_fingerprint=fingerprint_value,
            conversation_id="thread-main:plan:turn-1",
        )

    assert len({call[0] for call in engine.model.calls}) == 2
    assert all(":cache:" in str(call[0]) for call in engine.model.calls)
