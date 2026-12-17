"""被 DAB 判前缀冲突后，agent_node 必须换 epoch 原样重发一次。

前缀冲突 409 发生在 provider 调用之前，且本地快照在请求前就已持久化：不换
epoch 直接重发，撞的还是同一份已登记前缀，会一直 409。这里覆盖：

- 前缀冲突 → Host 原子推进一格 → 用新 epoch 重发同一 payload；
- 其它类别的 409（配额/权限等）→ 不重发，原样抛出。
"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.agent.nodes.agent_node import make_agent_node
from app.llm.proxy.context import (
    current_cache_epoch,
    current_cache_metadata_capability,
)
from app.llm.proxy.errors import error_from_event
from app.primitives.messages import AIMessage, HumanMessage
from app.runtime.context import current_thread_id

_PREFIX_DRIFT = {
    "type": "error",
    "status": 409,
    "code": "cache_prefix_drift",
    "detail": "historical cache prefix changed within the same cache epoch",
}
_QUOTA_CONFLICT = {
    "type": "error",
    "status": 409,
    "code": "QUOTA_EXHAUSTED",
    "detail": "quota conflict",
}


class _FakeBound:
    def __init__(self, recorder: dict, failures: list[dict]) -> None:
        self._recorder = recorder
        self._failures = failures

    def bind(self, **_kwargs):
        return self

    async def ainvoke(self, _messages):
        self._recorder["epochs"].append(current_cache_epoch.get())
        if self._failures:
            raise error_from_event(self._failures.pop(0))
        return AIMessage(content="ok")


class _FakeLLM:
    def __init__(self, recorder: dict, failures: list[dict]) -> None:
        self._recorder = recorder
        self._failures = failures

    def bind_tools(self, _tools):
        return _FakeBound(self._recorder, self._failures)


class _FakeEngine:
    def __init__(self, recorder: dict, failures: list[dict]) -> None:
        self._recorder = recorder
        self._failures = failures

    async def get_model(self, _model_id):
        return _FakeLLM(self._recorder, self._failures)

    async def get_model_profile(self, _model_id):
        return {"context_window": 200_000}


class _FakePromptBuilder:
    _last_sent_delta: set[str] | None = None

    async def build(self, _state, _tools, model_key=None):  # noqa: ARG002
        return "system"


def _state() -> dict:
    return {
        "messages": [HumanMessage(content="hi")],
        "model_config": {"agent": "test-model"},
        "active_skills": [],
        "iteration": 0,
        "cache_epoch": 4,
    }


class AgentNodeCacheRebaseTests(unittest.IsolatedAsyncioTestCase):
    async def _run(self, failures: list[dict]) -> tuple[dict, AsyncMock, dict | None]:
        recorder: dict = {"epochs": []}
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
        capability = current_cache_metadata_capability.set(True)
        thread = current_thread_id.set("thread-rebase")
        try:
            with patch("app.security_proxy.RustSecurityProxy", return_value=proxy):
                update = await node(_state())
        finally:
            current_thread_id.reset(thread)
            current_cache_metadata_capability.reset(capability)
        return recorder, proxy, update

    async def test_prefix_drift_resends_on_the_next_epoch(self) -> None:
        recorder, proxy, update = await self._run([_PREFIX_DRIFT])

        self.assertEqual(recorder["epochs"], [4, 5])
        self.assertEqual(update["cache_epoch"], 5)
        # 第二次提交的 CAS 期望值必须是被拒那次已经落盘的 epoch。
        commits = [call.kwargs for call in proxy.commit_cache_boundary.await_args_list]
        self.assertEqual(
            [(c["expected_epoch"], c["final_epoch"]) for c in commits],
            [(4, 4), (4, 5)],
        )

    async def test_other_conflicts_are_not_resent(self) -> None:
        recorder: dict = {"epochs": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder, [_QUOTA_CONFLICT]),
            tools=[],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )
        proxy = AsyncMock()
        proxy.commit_cache_boundary.side_effect = lambda **kwargs: {
            "persisted": True,
            "cache_epoch": kwargs["final_epoch"],
        }
        capability = current_cache_metadata_capability.set(True)
        thread = current_thread_id.set("thread-rebase")
        try:
            with patch("app.security_proxy.RustSecurityProxy", return_value=proxy):
                with self.assertRaises(Exception) as ctx:
                    await node(_state())
        finally:
            current_thread_id.reset(thread)
            current_cache_metadata_capability.reset(capability)

        self.assertIn("409", str(ctx.exception))
        self.assertEqual(recorder["epochs"], [4])


if __name__ == "__main__":
    unittest.main()
