"""差分场景的 ``initial_state``：走生产的 ``invocation_state.build_initial_state``，键集合与生产同步。

不调 ``prepare_invocation``：它和引擎无关，宿主 IO 又多（权限、缓存边界、项目规则、长期记忆、scope 快照……）。
这里把那些取值都给成「空 / 首轮」，场景只覆盖自己关心的几个键（经 ``request`` 改请求字段，经 ``**overrides`` 改 state）。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

from app.agent.runtime.testing.env import PARITY_MODEL_KEY

DEFAULT_CONTENT: Final = "你好"
FIRST_EPOCH: Final = 1


def turn_state(
    content: str = DEFAULT_CONTENT,
    *,
    thread_id: str,
    messages: list[Any] | None = None,
    request: Mapping[str, Any] | None = None,
    chat_mode: str = "agent",
    harness: bool = False,
    model_supports_vision: bool = False,
    plugin_bindings: list[dict[str, Any]] | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    from app.agent.context.project_instructions import empty_project_instructions
    from app.agent.context.token_calibration import seeded_state
    from app.agent.model_failover import reset_failover_fields
    from app.agent.model_slots import SLOT_AGENT
    from app.api.agent.contracts import MessageRequest
    from app.api.agent.invocation_state import TurnStateInputs, build_initial_state
    from app.primitives.messages import HumanMessage
    from app.tools.memory_tools import LongTermMemory

    req = MessageRequest(thread_id=thread_id, content=content, model_key=PARITY_MODEL_KEY, **dict(request or {}))
    turn = TurnStateInputs(
        req=req,
        messages=list(messages) if messages is not None else [HumanMessage(content=content)],
        active_skills=[],
        explicit_skills=[],
        definition_seen=None,
        head_values={},
        skill_runtime={},
        skill_allowed_tools=[],
        subagent_catalog="",
        context_cycle=None,
        model_config={SLOT_AGENT: PARITY_MODEL_KEY},
        model_supports_vision=model_supports_vision,
        long_term_memory=LongTermMemory(),
        project_instructions=empty_project_instructions(),
        active_instruction_content="",
        active_instruction_snapshots=[],
        instruction_bundle_fingerprint="",
        instructions_from_references=False,
        chat_mode=chat_mode,
        harness=harness,
        failover_fields=reset_failover_fields(),
        token_calibration=seeded_state(thread_id, PARITY_MODEL_KEY),
        plugin_bindings=list(plugin_bindings or []),
        hook_context_patches=[],
        hook_run_records=[],
        cache_epoch=FIRST_EPOCH,
        structure_fingerprint="",
        model_config_fingerprint="",
        mode_signature="",
        boundary_reasons=[],
        scope_snapshot={},
        scope_fingerprint="",
        scope_changed=False,
        cache_snapshot={},
        resume_snapshot=None,
    )
    state = build_initial_state(turn)
    state.update(overrides)
    return state
