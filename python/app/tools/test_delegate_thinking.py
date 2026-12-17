"""子代理继承父轮次思考设置：父关闭 > 带记忆原样继承 > 槽位档位 > 父档位（按模型校验）> 模型默认。"""

from __future__ import annotations

from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.model_slots import SLOT_AGENT, SLOT_SUBAGENT, SLOT_SUBAGENT_DEEP
from app.agent.slot_effort import ENABLE_THINKING_KEY, REASONING_EFFORT_KEY, state_thinking_metadata
from app.agent.subagents import TIER_DEEP, TIER_STANDARD
from app.config import model_assignments
from app.llm.model_catalog import CatalogModel
from app.primitives.messages import HumanMessage
from app.tools import delegate_run_steps as steps
from app.tools.delegate_thinking import SubagentThinking, parent_thinking, subagent_thinking

PARENT_MODEL = "parent-model"
OTHER_MODEL = "other-model"
HIGH = "high"
LOW = "low"
CATALOG_TARGET = "app.tools.delegate_thinking.enabled_models"


@pytest.fixture(autouse=True)
def _clean_assignments() -> Iterator[None]:
    model_assignments.clear()
    yield
    model_assignments.clear()


def _meta(enable_thinking: bool | None = None, effort: str | None = None, agent: str = PARENT_MODEL) -> dict[str, Any]:
    meta: dict[str, Any] = {"model_config": {SLOT_AGENT: agent}}
    if enable_thinking is not None:
        meta[ENABLE_THINKING_KEY] = enable_thinking
    if effort is not None:
        meta[REASONING_EFFORT_KEY] = effort
    return meta


def _catalog(*models: CatalogModel) -> AsyncMock:
    return AsyncMock(return_value=list(models))


class _ForkRun:
    def initial_state(self, base_state: dict[str, Any], task: str) -> dict[str, Any]:
        return {**base_state, "messages": [HumanMessage(content=task)]}


def _run(meta: dict[str, Any], sub_model: str, *, tier: str = TIER_STANDARD, forked: bool = False) -> Any:
    return SimpleNamespace(
        fork_run=_ForkRun() if forked else None,
        restored_state={},
        task="t",
        model_task="t",
        worktree=None,
        source="main",
        spec=SimpleNamespace(skills=None, capability="readonly", tier=tier),
        meta=meta,
        sub_model=sub_model,
        sub_supports_vision=False,
        worker_id="w",
        instance_thread_id="i",
        instance_id="",
        parent_thread_id="p",
        project_snapshot={},
        project_fingerprint="",
    )


async def _state(run: Any) -> dict[str, Any]:
    with patch.object(steps, "subagent_task_message", AsyncMock(return_value=("t", {}))):
        return await steps.initial_state(run, "ns")


def _thinking(state: dict[str, Any]) -> tuple[bool, str | None]:
    return state[ENABLE_THINKING_KEY], state[REASONING_EFFORT_KEY]


# ---- 第 1 级：父关闭 ----


@pytest.mark.asyncio
async def test_parent_disabled_disables_subagent_without_memory() -> None:
    state = await _state(_run(_meta(False, HIGH), PARENT_MODEL))
    assert _thinking(state) == (False, None)


@pytest.mark.asyncio
async def test_parent_disabled_disables_subagent_with_memory() -> None:
    state = await _state(_run(_meta(False, HIGH), PARENT_MODEL, forked=True))
    assert state[ENABLE_THINKING_KEY] is False


@pytest.mark.asyncio
async def test_parent_disabled_beats_slot_effort() -> None:
    model_assignments.set(SLOT_SUBAGENT, OTHER_MODEL)
    model_assignments.set_effort(SLOT_SUBAGENT, LOW)
    state = await _state(_run(_meta(False), OTHER_MODEL))
    assert _thinking(state) == (False, None)


# ---- 第 2 级：槽位档位 ----


@pytest.mark.asyncio
async def test_slot_effort_beats_parent_effort() -> None:
    model_assignments.set(SLOT_SUBAGENT, OTHER_MODEL)
    model_assignments.set_effort(SLOT_SUBAGENT, LOW)
    catalog = _catalog()
    with patch(CATALOG_TARGET, catalog):
        state = await _state(_run(_meta(True, HIGH), OTHER_MODEL))
    assert _thinking(state) == (True, LOW)
    catalog.assert_not_awaited()


# ---- 第 3 级：父档位（按模型校验）----


@pytest.mark.asyncio
async def test_same_model_inherits_parent_effort_without_catalog() -> None:
    catalog = _catalog()
    with patch(CATALOG_TARGET, catalog):
        state = await _state(_run(_meta(True, HIGH), PARENT_MODEL))
    assert _thinking(state) == (True, HIGH)
    catalog.assert_not_awaited()


@pytest.mark.asyncio
async def test_tier_model_offering_the_effort_inherits_it() -> None:
    model_assignments.set(SLOT_SUBAGENT_DEEP, OTHER_MODEL)
    catalog = _catalog(CatalogModel(OTHER_MODEL, OTHER_MODEL, ((LOW, "L"), (HIGH, "H"))))
    with patch(CATALOG_TARGET, catalog):
        state = await _state(_run(_meta(True, HIGH), OTHER_MODEL, tier=TIER_DEEP))
    assert _thinking(state) == (True, HIGH)


@pytest.mark.asyncio
async def test_tier_model_without_that_effort_id_drops_it() -> None:
    catalog = _catalog(CatalogModel(OTHER_MODEL, OTHER_MODEL, ((LOW, "L"),)))
    with patch(CATALOG_TARGET, catalog):
        state = await _state(_run(_meta(True, HIGH), OTHER_MODEL, tier=TIER_DEEP))
    assert _thinking(state) == (True, None)


@pytest.mark.asyncio
async def test_tier_model_without_thinking_drops_effort() -> None:
    catalog = _catalog(CatalogModel(OTHER_MODEL, OTHER_MODEL, ()))
    with patch(CATALOG_TARGET, catalog):
        state = await _state(_run(_meta(True, HIGH), OTHER_MODEL, tier=TIER_DEEP))
    assert _thinking(state) == (True, None)


@pytest.mark.asyncio
async def test_model_missing_from_catalog_drops_effort() -> None:
    with patch(CATALOG_TARGET, _catalog(CatalogModel(PARENT_MODEL, PARENT_MODEL, ((HIGH, "H"),)))):
        state = await _state(_run(_meta(True, HIGH), OTHER_MODEL))
    assert _thinking(state) == (True, None)


@pytest.mark.asyncio
async def test_catalog_unavailable_with_other_model_drops_effort() -> None:
    with patch(CATALOG_TARGET, _catalog()):
        state = await _state(_run(_meta(True, HIGH), OTHER_MODEL))
    assert _thinking(state) == (True, None)


# ---- 第 4 级：模型默认 ----


@pytest.mark.asyncio
async def test_parent_unset_falls_back_to_provider_default() -> None:
    catalog = _catalog()
    with patch(CATALOG_TARGET, catalog):
        state = await _state(_run(_meta(), OTHER_MODEL))
    assert _thinking(state) == (True, None)
    catalog.assert_not_awaited()


@pytest.mark.asyncio
async def test_metadata_without_thinking_keys_falls_back_to_provider_default() -> None:
    state = await _state(_run({}, OTHER_MODEL))
    assert _thinking(state) == (True, None)


# ---- 带记忆 ----


@pytest.mark.asyncio
async def test_memory_inherits_parent_values_and_ignores_slot_effort() -> None:
    model_assignments.set(SLOT_AGENT, PARENT_MODEL)
    model_assignments.set_effort(SLOT_AGENT, LOW)
    state = await _state(_run(_meta(True, HIGH), PARENT_MODEL, forked=True))
    assert _thinking(state) == (True, HIGH)


@pytest.mark.asyncio
async def test_memory_after_parent_failover_inherits_without_catalog() -> None:
    # 父轮次已 failover 到别的模型：冻结请求里已绑好这组参数，子代理原样沿用，不按清单校验。
    catalog = _catalog(CatalogModel(OTHER_MODEL, OTHER_MODEL, ()))
    with patch(CATALOG_TARGET, catalog):
        state = await _state(_run(_meta(True, HIGH, agent=PARENT_MODEL), OTHER_MODEL, forked=True))
    assert _thinking(state) == (True, HIGH)
    catalog.assert_not_awaited()


# ---- 数据来源 ----


def test_tool_node_metadata_carries_state_thinking() -> None:
    assert state_thinking_metadata({}) == {ENABLE_THINKING_KEY: True, REASONING_EFFORT_KEY: None}
    meta = state_thinking_metadata({ENABLE_THINKING_KEY: False, REASONING_EFFORT_KEY: HIGH})
    assert parent_thinking(meta) == SubagentThinking(False, HIGH)


@pytest.mark.asyncio
async def test_resolver_never_raises_on_odd_metadata() -> None:
    meta = {"model_config": "not-a-dict", REASONING_EFFORT_KEY: HIGH}
    with patch(CATALOG_TARGET, _catalog()):
        assert await subagent_thinking(meta, OTHER_MODEL, (), forked=False) == SubagentThinking()
