"""子代理并发执行回归。

`SUBAGENT_MAX_PARALLEL_CALLS` / tool 描述里的"每轮最多 3 个**并行**子代理"曾长期
是空话:`partition_tool_calls` 用权限口径的 `READONLY_TOOLS` 判定,而 `subagent`
不在其中,于是同一轮响应里的 3 个子代理调用被归进"写"组,由 `execute_partitioned`
一个个 await 跑完——dev 实测三个调研串成 5 分钟 × 3。

所以这里锁两件事:分组把 subagent 判成可并发（结构），以及 `execute_partitioned`
真的让它们同时在跑（行为）。只测前者不够:分组对了而执行分支写反,现象一模一样。
"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from app.agent.nodes.tool_confirm import ToolConfirmationResult
from app.agent.nodes.tool_execution import gate_tool_calls
from app.agent.nodes.tool_node import (
    MAX_PARALLEL_TOOL_CALLS,
    MAX_SUBAGENT_CALLS_PER_TURN,
    execute_partitioned,
    partition_tool_calls,
)
from app.config import config as app_config
from app.primitives.tools import StructuredTool
from app.tools.delegate_constants import SUBAGENT_ACTION_BRANCH_CREATE, SUBAGENT_TOOL_NAME
from app.tools.delegate_limits import subagent_concurrency


def _call(name: str, call_id: str) -> dict:
    return {"name": name, "id": call_id, "args": {}}


class PartitionTests(unittest.TestCase):
    def test_subagent_calls_form_one_parallel_group(self) -> None:
        groups = partition_tool_calls([_call(SUBAGENT_TOOL_NAME, f"c{i}") for i in range(MAX_SUBAGENT_CALLS_PER_TURN)])
        self.assertEqual(len(groups), 1)
        is_parallel_safe, calls = groups[0]
        self.assertTrue(is_parallel_safe)
        self.assertEqual(len(calls), MAX_SUBAGENT_CALLS_PER_TURN)

    def test_subagent_merges_with_adjacent_readonly_and_writes_stay_serial(self) -> None:
        groups = partition_tool_calls(
            [
                _call("read", "c1"),
                _call(SUBAGENT_TOOL_NAME, "c2"),
                _call("file_create", "c3"),
                _call(SUBAGENT_TOOL_NAME, "c4"),
            ]
        )
        shapes = [(is_ps, [c["id"] for c in calls]) for is_ps, calls in groups]
        self.assertEqual(
            shapes,
            [(True, ["c1", "c2"]), (False, ["c3"]), (True, ["c4"])],
        )

    def test_parallel_budget_covers_the_per_turn_subagent_cap(self) -> None:
        # 信号量小于每轮上限时,"N 个并行"会被静默削成更小的一批 —— 子代理用自己的信号量。
        self.assertGreaterEqual(subagent_concurrency(), MAX_SUBAGENT_CALLS_PER_TURN)

    def test_concurrency_setting_lowers_the_per_turn_cap(self) -> None:
        calls = [_call(SUBAGENT_TOOL_NAME, f"c{i}") for i in range(MAX_SUBAGENT_CALLS_PER_TURN)]
        with patch.object(app_config, "subagent_max_concurrency", 2):
            allowed, rejected = gate_tool_calls(calls)
        self.assertEqual([c["id"] for c in allowed], ["c0", "c1"])
        self.assertEqual(len(rejected), MAX_SUBAGENT_CALLS_PER_TURN - 2)

    def test_branch_actions_do_not_take_dispatch_slots(self) -> None:
        branch_calls = [_call(SUBAGENT_TOOL_NAME, f"b{i}") for i in range(MAX_SUBAGENT_CALLS_PER_TURN)]
        for call in branch_calls:
            call["args"] = {"action": SUBAGENT_ACTION_BRANCH_CREATE, "branch": call["id"]}
        runs = [_call(SUBAGENT_TOOL_NAME, f"r{i}") for i in range(MAX_SUBAGENT_CALLS_PER_TURN)]
        allowed, rejected = gate_tool_calls(branch_calls + runs)
        self.assertEqual(len(allowed), 2 * MAX_SUBAGENT_CALLS_PER_TURN)
        self.assertEqual(rejected, [])

    def test_invalid_concurrency_setting_falls_back_to_max(self) -> None:
        with patch.object(app_config, "subagent_max_concurrency", 99):
            self.assertEqual(subagent_concurrency(), MAX_SUBAGENT_CALLS_PER_TURN)

    def test_operator_calls_run_in_parallel_with_researchers(self) -> None:
        researcher = _call(SUBAGENT_TOOL_NAME, "research")
        researcher["args"] = {"name": "researcher", "action": "run"}
        first = _call(SUBAGENT_TOOL_NAME, "operator-1")
        first["args"] = {"name": "operator", "action": "run", "instance_id": "writer"}
        second = _call(SUBAGENT_TOOL_NAME, "operator-2")
        second["args"] = {"name": "operator", "action": "run", "instance_id": "writer"}
        groups = partition_tool_calls([researcher, first, second])
        # 直接写主工作区的单写者限制由 delegate_worktree.claim_direct 保证，不再靠分组。
        self.assertEqual(
            [(parallel, [call["id"] for call in calls]) for parallel, calls in groups],
            [(True, ["research", "operator-1", "operator-2"])],
        )

    def test_parallel_rule_proposals_are_serialized_without_dropping_calls(self) -> None:
        calls = [_call("rule_proposal", f"proposal-{index}") for index in range(3)]
        groups = partition_tool_calls(calls)
        self.assertEqual(
            [(parallel, [call["id"] for call in grouped]) for parallel, grouped in groups],
            [(False, ["proposal-0", "proposal-1", "proposal-2"])],
        )


class ExecutionOverlapTests(unittest.IsolatedAsyncioTestCase):
    async def test_subagents_actually_run_concurrently(self) -> None:
        running = 0
        peak = 0
        started = asyncio.Event()

        async def _run(**kwargs) -> str:  # noqa: ARG001
            nonlocal running, peak
            running += 1
            peak = max(peak, running)
            # 每个调用都必须等到最后一个也进来,串行执行会在此超时而非悄悄通过。
            if running >= MAX_SUBAGENT_CALLS_PER_TURN:
                started.set()
            await asyncio.wait_for(started.wait(), timeout=2)
            running -= 1
            return "ok"

        tool_map = {
            SUBAGENT_TOOL_NAME: StructuredTool.from_function(
                coroutine=_run, name=SUBAGENT_TOOL_NAME, description="fake"
            )
        }
        calls = [_call(SUBAGENT_TOOL_NAME, f"c{i}") for i in range(MAX_SUBAGENT_CALLS_PER_TURN)]

        results = await execute_partitioned(
            partition_tool_calls(calls),
            tool_map,
            asyncio.Semaphore(MAX_PARALLEL_TOOL_CALLS),
            {"metadata": {"thread_id": "t1"}},
        )

        self.assertEqual(peak, MAX_SUBAGENT_CALLS_PER_TURN)
        self.assertEqual(len(results), MAX_SUBAGENT_CALLS_PER_TURN)
        self.assertTrue(all(tr["success"] for _msg, tr in results))
        # 结果顺序必须与调用顺序一致:tool_call_id 与 ToolMessage 的配对靠它。
        self.assertEqual(
            [tr["tool_call_id"] for _msg, tr in results], [f"c{i}" for i in range(MAX_SUBAGENT_CALLS_PER_TURN)]
        )

    async def test_subagents_do_not_take_the_shared_tool_budget(self) -> None:
        # 全局信号量只有 1 个名额，子代理仍要同时跑满每轮上限。
        running = peak = 0
        started = asyncio.Event()

        async def _run(**kwargs) -> str:  # noqa: ARG001
            nonlocal running, peak
            running += 1
            peak = max(peak, running)
            if running >= MAX_SUBAGENT_CALLS_PER_TURN:
                started.set()
            await asyncio.wait_for(started.wait(), timeout=2)
            running -= 1
            return "ok"

        tool_map = {
            SUBAGENT_TOOL_NAME: StructuredTool.from_function(coroutine=_run, name=SUBAGENT_TOOL_NAME, description="f")
        }
        calls = [_call(SUBAGENT_TOOL_NAME, f"c{i}") for i in range(MAX_SUBAGENT_CALLS_PER_TURN)]
        await execute_partitioned(
            partition_tool_calls(calls), tool_map, asyncio.Semaphore(1), {"metadata": {"thread_id": "t1"}}
        )
        self.assertEqual(peak, MAX_SUBAGENT_CALLS_PER_TURN)

    async def test_each_rule_proposal_call_gets_one_final_tool_message(self) -> None:
        async def _run(**kwargs) -> str:  # noqa: ARG001
            return "Error: RULE_PROPOSAL_REJECTED_BY_USER"

        calls = [_call("rule_proposal", f"proposal-{index}") for index in range(3)]
        tool_map = {
            "rule_proposal": StructuredTool.from_function(
                coroutine=_run,
                name="rule_proposal",
                description="fake proposal",
            )
        }
        with patch(
            "app.agent.nodes.tool_execution.confirm_before_run",
            new=AsyncMock(return_value=ToolConfirmationResult()),
        ):
            results = await execute_partitioned(
                partition_tool_calls(calls),
                tool_map,
                asyncio.Semaphore(MAX_PARALLEL_TOOL_CALLS),
                {"metadata": {"thread_id": "t1"}},
            )

        self.assertEqual(len(results), len(calls))
        self.assertEqual(
            [message.tool_call_id for message, _trace in results],
            [call["id"] for call in calls],
        )
        self.assertTrue(all(message.content for message, _trace in results))


if __name__ == "__main__":
    unittest.main()
