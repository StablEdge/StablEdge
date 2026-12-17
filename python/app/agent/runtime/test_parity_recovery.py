"""差分对黄金文件（批 1 录制）：恢复与校验门——插件校验门驳回重跑、Skill 结果拒收重发、模型重试与兜底切换、409 rebase。

场景编号对应对齐稿 §7.2 的 S4、S8、S9、S25。这几条都在 agent 节点里原地改写消息（按 id 替换、REMOVE 再写），
reducer 语义必须与录制时的 langgraph 一致，是差分重点。
"""

from __future__ import annotations

from contextlib import ExitStack, contextmanager
from typing import Any, Final
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.runtime.testing.builders import scenario
from app.agent.runtime.testing.env import PARITY_MODEL_KEY
from app.agent.runtime.testing.parity import RunContext, Scenario, assert_parity
from app.agent.runtime.testing.scripted_dab import DabTurn, calls, error_event, reply, route_by_field
from app.agent.runtime.testing.states import turn_state

PLUGIN_TOOL: Final = "plugin_workspace"
SKILL_TOOL: Final = "skill"
SKILL_CALL_ID: Final = "call_skill_1"
SKILL_BODY: Final = "synthetic skill result body"
BACKUP_MODEL: Final = "parity-backup"
BACKUP_LANE: Final = "backup"
FRAME_TYPE: Final = "type"
FRAME_APPROVAL: Final = "tool_permission_request"
PLUGIN_BINDING: Final = {
    "instance_id": "instance-1",
    "plugin_id": "stabledge.task-board",
    "plugin_version": "0.1.0",
    "workspace_id": "main",
    "snapshot_version": 1,
    "skill_name": "plugin.stabledge.task-board",
}
#: 写动作被受理但没生效：校验门据此驳回。
NOT_APPLIED: Final = '{"accepted":true,"applied":false,"snapshot_version":1}'
#: 驳回重试 2 次后第 3 次直接拦下（``MAX_PLUGIN_GUARD_RETRIES``），共 4 次模型回合。
GUARD_ANSWER_TURNS: Final = 3
#: 主模型一直 429：重试次数由 ``LLM_RETRY_BACKOFF_SECONDS`` 决定，回合给足，用不完不报错。
PRIMARY_FAILURES: Final = 8
HTTP_CONFLICT: Final = 409
HTTP_RATE_LIMITED: Final = 429


def _plugin_tool(_ctx: RunContext) -> list[Any]:
    from app.primitives.tools import StructuredTool

    async def _run(action: str, instance_id: str = "", event: str = "", action_name: str = "") -> str:
        return NOT_APPLIED

    description = "plugin_workspace：插件工作区（测试桩，写动作总是未生效）"
    return [StructuredTool.from_function(coroutine=_run, name=PLUGIN_TOOL, description=description)]


def _approve(_ctx: RunContext, frame: dict[str, Any]) -> None:
    from app.agent.services.tool_permissions import permission_manager

    if frame.get(FRAME_TYPE) == FRAME_APPROVAL:
        assert permission_manager.submit_approval(str(frame["approval_id"]), True)


def _plugin_script() -> list[DabTurn]:
    write = {"action": "invoke_action", "instance_id": "instance-1", "event": "add_card", "action_name": "加卡片"}
    answers = [DabTurn(reply("卡片已经加好了。")) for _ in range(GUARD_ANSWER_TURNS)]
    return [DabTurn(calls(("call_invoke", PLUGIN_TOOL, write))), *answers]


def _plugin_scenario(name: str, *, retractable: bool) -> Scenario:
    return scenario(
        name,
        _plugin_script,
        tools=_plugin_tool,
        on_frame=_approve,
        state={"plugin_bindings": [PLUGIN_BINDING], "request": {"retractable_text": retractable}},
    )


def _skill_history_state(thread_id: str) -> dict[str, Any]:
    from app.primitives.messages import AIMessage, HumanMessage, ToolMessage

    call = {"id": SKILL_CALL_ID, "name": SKILL_TOOL, "args": {"skill_name": "synthetic"}}
    messages = [
        HumanMessage(content="用技能处理一下", id="m-human"),
        AIMessage(content="", tool_calls=[call], id="m-ai"),
        ToolMessage(content=SKILL_BODY, tool_call_id=SKILL_CALL_ID, name=SKILL_TOOL, id="m-skill"),
    ]
    return turn_state("用技能处理一下", thread_id=thread_id, messages=messages)


def _skill_rejected() -> list[DabTurn]:
    from app.llm.proxy.upstream_error import CATEGORY_DAB_ENCRYPTION_SKILL

    rejected = error_event(
        "SYNTHETIC_SKILL_RESULT_INVALID",
        "synthetic skill result rejected",
        retryable=False,
        status=400,
        category=CATEGORY_DAB_ENCRYPTION_SKILL,
        details={"tool_use_ids": [SKILL_CALL_ID]},
    )
    return [DabTurn([rejected]), DabTurn(reply("技能结果不可用，换个方式处理。"))]


def _transient_then_ok() -> list[DabTurn]:
    overloaded = error_event("PROVIDER_OVERLOADED", "busy", retryable=True, status=502)
    return [DabTurn([overloaded]), DabTurn(reply("重试后成功。"))]


def _failover_script() -> dict[str, list[DabTurn]]:
    limited = {"code": "PROVIDER_RATE_LIMITED", "detail": "slow down"}
    primary = [DabTurn(status=HTTP_RATE_LIMITED, body=limited) for _ in range(PRIMARY_FAILURES)]
    return {"main": primary, BACKUP_LANE: [DabTurn(reply("兜底模型的回答。"))]}


@contextmanager
def _failover_catalog(_ctx: RunContext) -> Any:
    from app.agent import model_failover
    from app.llm.model_catalog import CatalogModel, CatalogSnapshot

    catalog = CatalogSnapshot(
        models=(CatalogModel(key=PARITY_MODEL_KEY, name="Primary"), CatalogModel(key=BACKUP_MODEL, name="Backup"))
    )
    with ExitStack() as stack:
        stack.enter_context(patch.object(model_failover, "_catalog_snapshot", AsyncMock(return_value=catalog)))
        stack.enter_context(patch.object(model_failover, "default_agent_slot", return_value=""))
        stack.enter_context(patch.object(model_failover.fallback_chain_store, "get", return_value=[BACKUP_MODEL]))
        yield


def _prefix_drift() -> list[DabTurn]:
    body = {"code": "cache_prefix_drift", "detail": "historical cache prefix changed within the same cache epoch"}
    return [DabTurn(status=HTTP_CONFLICT, body=body), DabTurn(reply("rebase 之后的回答。"))]


SCENARIOS: Final[list[Scenario]] = [
    _plugin_scenario("s04_plugin_guard_retry_blocked", retractable=False),
    _plugin_scenario("s04b_plugin_guard_retractable", retractable=True),
    scenario(
        "s08_skill_result_withheld_resend",
        _skill_rejected,
        state_factory=_skill_history_state,
        capability=True,
    ),
    scenario("s09_transient_error_retried", _transient_then_ok),
    scenario(
        "s09b_rate_limited_failover",
        _failover_script,
        router=route_by_field("model_key", {BACKUP_MODEL: BACKUP_LANE}),
        patches=_failover_catalog,
        capability=True,
    ),
    scenario("s25_cache_prefix_drift_rebase", _prefix_drift, capability=True),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", SCENARIOS, ids=lambda case: case.name)
async def test_recovery_parity(case: Scenario) -> None:
    await assert_parity(case)
