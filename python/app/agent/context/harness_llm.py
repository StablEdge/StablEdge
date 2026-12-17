"""Task-local cache/context isolation for Harness auxiliary LLM roles."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from app.agent.context.cache_boundary import (
    bind_cache_decision,
    build_cache_snapshot,
    cache_boundary_coordinator,
    cache_namespace_fingerprint,
    instruction_snapshot_fingerprint,
)
from app.agent.context.cache_metadata import fingerprint
from app.llm.proxy.context import current_conversation_id
from app.primitives.messages import BaseMessage
from app.primitives.tools import BaseTool

ROLE_PLANNER = "harness_planner"
ROLE_REVIEW = "harness_review"
ROLE_SUMMARY = "harness_summary"
ROLE_PLAN = "plan"


def harness_conversation_id(
    base_thread_id: str,
    role: str,
    *,
    turn_id: str = "",
    plan_id: str = "",
    todo_id: str = "",
    submission_id: str = "",
) -> str:
    base = base_thread_id or current_conversation_id.get() or "harness"
    if role == ROLE_PLANNER:
        return f"{base}:harness:planner:{turn_id or 'turn'}"
    if role == ROLE_PLAN:
        return f"{base}:plan:{turn_id or 'turn'}"
    if role == ROLE_REVIEW:
        return f"{base}:harness:reviewer:{plan_id or 'plan'}:{todo_id or 'todo'}"
    if role == ROLE_SUMMARY:
        return f"{base}:harness:end:{plan_id or 'plan'}"
    raise ValueError(f"Unknown Harness LLM role: {role}")


@contextmanager
def isolated_harness_llm(
    *,
    conversation_id: str,
    role: str,
    system_content: str,
    messages: list[BaseMessage],
    tools: list[BaseTool] | None = None,
    epoch: int = 1,
    model_key: str = "",
    project_instructions_fingerprint: str = "",
    global_memory: str = "",
) -> Iterator[None]:
    """Build and bind a role-isolated decision through the shared coordinator."""
    # 角色槽位的思考强度会随请求发出（`orchestrator._invoke_json_model`），快照也要计入；
    # slot_effort 反过来要用本模块的 ROLE_* 常量，所以在这里延迟导入。
    from app.agent.slot_effort import role_effort_params

    role_tools = tools or []
    instruction_fingerprint = instruction_snapshot_fingerprint(
        project_instructions_fingerprint=project_instructions_fingerprint,
        global_memory=global_memory,
    )
    snapshot = build_cache_snapshot(
        system_content=system_content,
        tools=role_tools,
        messages=messages,
        model_key=model_key,
        request_options=role_effort_params(role, model_key),
        scope_fingerprint=fingerprint({"role": role, "project_instructions": project_instructions_fingerprint}),
        instruction_fingerprint=instruction_fingerprint,
        mode_signature=role,
        model_config_fingerprint=fingerprint({"namespace": conversation_id, "model_key": model_key}),
    )
    # Child snapshots are not Host-persisted; include the complete structural
    # fingerprint in the deterministic namespace so process restart cannot
    # reuse an incompatible DAB prefix at epoch 1.
    isolated_namespace = f"{conversation_id}:cache:{cache_namespace_fingerprint(snapshot)[7:]}"
    decision = cache_boundary_coordinator.decide(
        namespace=isolated_namespace,
        current_epoch=epoch,
        previous_snapshot=None,
        current_snapshot=snapshot,
        role=role,
    )
    with bind_cache_decision(decision, purpose=role):
        yield
