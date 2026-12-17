"""agent_node 接入兜底模型切换：换模型重建请求、推进 epoch、轮内粘滞、定时回试主模型与下一轮回原模型。"""

from __future__ import annotations

import time
import unittest
from unittest.mock import AsyncMock, patch

from app.agent import model_failover
from app.agent.context.cache_boundary import BoundaryReason
from app.agent.model_failover import reset_failover_fields
from app.agent.model_failover_constants import (
    CUSTOM_EVENT_MODEL_FAILOVER,
    FAILOVER_REASON_PRIMARY_RESTORED,
    PRIMARY_RECHECK_DISABLED,
    PRIMARY_RECHECK_INTERVAL_SECONDS,
    STATE_FAILOVER_MODEL,
    STATE_FAILOVER_RECHECK_AT,
    STATE_FAILOVER_TRIED_MODELS,
)
from app.agent.nodes import agent_node_invoke
from app.agent.nodes.agent_node import make_agent_node
from app.llm.model_catalog import CatalogModel, CatalogSnapshot
from app.llm.proxy.context import current_cache_epoch, current_cache_metadata_capability
from app.llm.proxy.errors import error_from_event
from app.primitives.messages import AIMessage, HumanMessage
from app.runtime.context import current_thread_id

_RATE_LIMITED = {"type": "error", "status": 429, "code": "PROVIDER_RATE_LIMITED", "detail": "slow down"}
_AUTH = {"type": "error", "status": 401, "code": "DESKTOP_TOKEN_INVALID", "detail": "login again"}
_OVERLOADED = {"type": "error", "status": 502, "code": "PROVIDER_OVERLOADED", "retryable": True, "detail": "busy"}
_OVERFLOW = {"type": "error", "status": 400, "code": "CONTEXT_TIER_LIMIT_EXCEEDED", "detail": "too long"}
#: 早已过去的回试时间（大于 0 即已计时）。
_DUE_AT = 1.0
#: 测试目录：只有主模型与兜底模型，显示名互不相同、没有后继声明。
_CATALOG = CatalogSnapshot(
    models=(CatalogModel(key="primary", name="Primary"), CatalogModel(key="backup", name="Backup"))
)


def _sticky(recheck_at: float) -> dict:
    return {
        STATE_FAILOVER_MODEL: "backup",
        STATE_FAILOVER_TRIED_MODELS: ["primary"],
        STATE_FAILOVER_RECHECK_AT: recheck_at,
    }


class _FakeBound:
    def __init__(self, model: str, recorder: dict, failures: dict[str, list[dict]]) -> None:
        self._model = model
        self._recorder = recorder
        self._failures = failures

    def bind(self, **_kwargs):
        return self

    async def ainvoke(self, _messages):
        self._recorder["calls"].append((self._model, current_cache_epoch.get()))
        pending = self._failures.get(self._model) or []
        if pending:
            raise error_from_event(pending.pop(0))
        return AIMessage(content=f"answer from {self._model}")


class _FakeLLM:
    def __init__(self, model: str, recorder: dict, failures: dict[str, list[dict]]) -> None:
        self._args = (model, recorder, failures)

    def bind_tools(self, _tools):
        return _FakeBound(*self._args)


class _FakeEngine:
    def __init__(self, recorder: dict, failures: dict[str, list[dict]]) -> None:
        self._recorder = recorder
        self._failures = failures

    async def get_model(self, model_id):
        return _FakeLLM(model_id, self._recorder, self._failures)

    async def get_model_profile(self, _model_id):
        return {"context_window": 200_000}


class _FakePromptBuilder:
    _last_sent_delta: set[str] | None = None

    async def build(self, _state, _tools, model_key=None):  # noqa: ARG002
        return "system"


def _state(**extra) -> dict:
    return {
        "messages": [HumanMessage(content="hi")],
        "model_config": {"agent": "primary"},
        "active_skills": [],
        "iteration": 0,
        "cache_epoch": 2,
        **extra,
    }


class AgentNodeFailoverTests(unittest.IsolatedAsyncioTestCase):
    async def _run(self, failures: dict[str, list[dict]], state: dict, *, chain: list[str]):
        recorder: dict = {"calls": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder, failures),
            tools=[],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )
        proxy = AsyncMock()
        proxy.commit_cache_boundary.side_effect = lambda **kwargs: {
            "persisted": True,
            "cache_epoch": kwargs["final_epoch"],
        }
        emitted: list[tuple[str, dict]] = []

        async def capture(name, payload, _config):
            emitted.append((name, payload))

        capability = current_cache_metadata_capability.set(True)
        thread = current_thread_id.set("thread-failover")
        try:
            with (
                patch("app.security_proxy.RustSecurityProxy", return_value=proxy),
                patch.object(model_failover, "emit_custom_event", capture),
                patch.object(agent_node_invoke, "emit_custom_event", capture),
                patch.object(model_failover, "_catalog_snapshot", AsyncMock(return_value=_CATALOG)),
                patch.object(model_failover, "default_agent_slot", return_value=""),
                patch.object(model_failover.fallback_chain_store, "get", return_value=chain),
                patch("app.agent.llm_retry.asyncio.sleep", AsyncMock()),
            ):
                update = await node(state)
        finally:
            current_thread_id.reset(thread)
            current_cache_metadata_capability.reset(capability)
        return recorder, update, emitted

    async def test_rate_limited_primary_switches_to_backup_and_sticks(self) -> None:
        recorder, update, emitted = await self._run({"primary": [_RATE_LIMITED] * 4}, _state(), chain=["backup"])
        models = [model for model, _epoch in recorder["calls"]]
        self.assertEqual(models[-1], "backup")
        self.assertTrue(all(m == "primary" for m in models[:-1]))
        # 换模型 = model 指纹变化：按 MODEL_CHANGED 推进 epoch 后再发。
        primary_epoch = recorder["calls"][0][1]
        self.assertEqual(recorder["calls"][-1][1], primary_epoch + 1)
        self.assertEqual(update["cache_epoch"], primary_epoch + 1)
        failover = [p for name, p in emitted if name == CUSTOM_EVENT_MODEL_FAILOVER]
        self.assertEqual(len(failover), 1)
        self.assertEqual(
            (failover[0]["from_model"], failover[0]["to_model"], failover[0]["reason"]),
            ("primary", "backup", "rate_limited"),
        )
        epoch_events = [p for name, p in emitted if name == "cache_epoch"]
        self.assertIn(BoundaryReason.MODEL_CHANGED.value, epoch_events[-1]["boundary_reasons"])
        self.assertEqual(update[STATE_FAILOVER_MODEL], "backup")
        self.assertEqual(update[STATE_FAILOVER_TRIED_MODELS], ["primary"])
        self.assertEqual(update["messages"][-1].content, "answer from backup")

    async def test_sticky_state_starts_from_backup_in_same_turn(self) -> None:
        state = _state(**{STATE_FAILOVER_MODEL: "backup", STATE_FAILOVER_TRIED_MODELS: ["primary"]})
        before = time.time()
        recorder, update, emitted = await self._run({}, state, chain=["backup"])
        self.assertEqual([m for m, _ in recorder["calls"]], ["backup"])
        self.assertEqual(update[STATE_FAILOVER_MODEL], "backup")
        self.assertFalse([n for n, _ in emitted if n == CUSTOM_EVENT_MODEL_FAILOVER])
        # 升级前的检查点没有回试时间：从这次起计时。
        self.assertGreaterEqual(update[STATE_FAILOVER_RECHECK_AT], before + PRIMARY_RECHECK_INTERVAL_SECONDS)

    async def test_first_switch_schedules_primary_recheck(self) -> None:
        before = time.time()
        _recorder, update, _emitted = await self._run({"primary": [_RATE_LIMITED] * 4}, _state(), chain=["backup"])
        self.assertGreaterEqual(update[STATE_FAILOVER_RECHECK_AT], before + PRIMARY_RECHECK_INTERVAL_SECONDS)

    async def test_sticky_before_recheck_time_stays_on_backup(self) -> None:
        later = time.time() + PRIMARY_RECHECK_INTERVAL_SECONDS
        recorder, update, _emitted = await self._run({}, _state(**_sticky(later)), chain=["backup"])
        self.assertEqual([m for m, _ in recorder["calls"]], ["backup"])
        self.assertEqual(update[STATE_FAILOVER_RECHECK_AT], later)

    async def test_recovered_primary_switches_back_and_clears_sticky(self) -> None:
        recorder, update, emitted = await self._run({}, _state(**_sticky(_DUE_AT)), chain=["backup"])
        self.assertEqual([m for m, _ in recorder["calls"]], ["primary"])
        self.assertEqual(update[STATE_FAILOVER_MODEL], "")
        self.assertEqual(update[STATE_FAILOVER_TRIED_MODELS], [])
        self.assertEqual(update[STATE_FAILOVER_RECHECK_AT], 0.0)
        self.assertEqual(update["messages"][-1].content, "answer from primary")
        restored = [p for name, p in emitted if name == CUSTOM_EVENT_MODEL_FAILOVER]
        self.assertEqual(len(restored), 1)
        self.assertEqual(
            (restored[0]["from_model"], restored[0]["to_model"], restored[0]["reason"]),
            ("backup", "primary", FAILOVER_REASON_PRIMARY_RESTORED),
        )

    async def test_failed_recheck_sends_once_then_returns_to_backup_silently(self) -> None:
        for failure in (_RATE_LIMITED, _OVERLOADED):
            with self.subTest(code=failure["code"]):
                before = time.time()
                recorder, update, emitted = await self._run(
                    {"primary": [failure] * 4}, _state(**_sticky(_DUE_AT)), chain=["backup"]
                )
                # 回试只发一次，不退避重试；不提示、不占切换次数。
                self.assertEqual([m for m, _ in recorder["calls"]], ["primary", "backup"])
                self.assertFalse([n for n, _ in emitted if n == CUSTOM_EVENT_MODEL_FAILOVER])
                self.assertEqual(update[STATE_FAILOVER_MODEL], "backup")
                self.assertEqual(update[STATE_FAILOVER_TRIED_MODELS], ["primary"])
                self.assertGreaterEqual(update[STATE_FAILOVER_RECHECK_AT], before + PRIMARY_RECHECK_INTERVAL_SECONDS)
                self.assertEqual(update["messages"][-1].content, "answer from backup")

    async def test_context_overflow_recheck_stops_rechecking_this_turn(self) -> None:
        recorder, update, _emitted = await self._run(
            {"primary": [_OVERFLOW]}, _state(**_sticky(_DUE_AT)), chain=["backup"]
        )
        self.assertEqual([m for m, _ in recorder["calls"]], ["primary", "backup"])
        self.assertEqual(update[STATE_FAILOVER_RECHECK_AT], PRIMARY_RECHECK_DISABLED)

    async def test_disabled_recheck_never_tries_primary(self) -> None:
        state = _state(**_sticky(PRIMARY_RECHECK_DISABLED))
        recorder, update, _emitted = await self._run({}, state, chain=["backup"])
        self.assertEqual([m for m, _ in recorder["calls"]], ["backup"])
        self.assertEqual(update[STATE_FAILOVER_RECHECK_AT], PRIMARY_RECHECK_DISABLED)

    async def test_next_turn_reset_returns_to_primary(self) -> None:
        state = _state(**reset_failover_fields())
        recorder, update, _emitted = await self._run({}, state, chain=["backup"])
        self.assertEqual([m for m, _ in recorder["calls"]], ["primary"])
        self.assertNotIn(STATE_FAILOVER_MODEL, update)

    async def test_auth_failure_never_switches(self) -> None:
        with self.assertRaises(Exception) as ctx:
            await self._run({"primary": [_AUTH]}, _state(), chain=["backup"])
        self.assertIn("401", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
