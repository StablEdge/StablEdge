"""前缀冲突 409 后按 DAB 的 ``next_free_epoch`` 换 epoch，先持久化再重发。

本地值只 +1 会撞上 DAB 早已登记的下一格（79 → 80 → 81 连续 409）：
- 带 next_free_epoch（字符串或 int）→ 直接跳到 max(本地 + 1, next_free_epoch)，Host 提交带 ``catch_up``；
- 不带或非法 → 退回 max(本地, 进程内已知最大) + 1；
- 连续冲突最多换 ``MAX_CACHE_CONFLICT_REBASES`` 次，之后原样抛出。
"""

from __future__ import annotations

import unittest
from typing import Any
from unittest.mock import AsyncMock, patch

from app.agent.context.cache_boundary_constants import MAX_CACHE_CONFLICT_REBASES
from app.agent.context.cache_epoch_ledger import known_epoch, note_epoch, reset_epoch_ledger
from app.agent.nodes.agent_node import make_agent_node
from app.llm.proxy.context import current_cache_epoch, current_cache_metadata_capability
from app.llm.proxy.errors import error_from_event
from app.primitives.messages import AIMessage, HumanMessage
from app.runtime.context import current_thread_id

_THREAD = "thread-next-free"
_LOCAL = 79


def _drift(next_free: Any = None) -> dict[str, Any]:
    event: dict[str, Any] = {
        "type": "error",
        "status": 409,
        "code": "cache_prefix_drift",
        "details": {"reason": "header_changed", "cache_epoch": str(_LOCAL)},
        "safe_to_rebase": True,
    }
    if next_free is not None:
        event["next_free_epoch"] = next_free
    return event


class _FakeBound:
    def __init__(self, recorder: dict[str, list[int]], failures: list[dict[str, Any]]) -> None:
        self._recorder = recorder
        self._failures = failures

    def bind(self, **_kwargs: Any) -> _FakeBound:
        return self

    async def ainvoke(self, _messages: Any) -> AIMessage:
        self._recorder["epochs"].append(current_cache_epoch.get())
        if self._failures:
            raise error_from_event(self._failures.pop(0))
        return AIMessage(content="ok")


class _FakeLLM:
    def __init__(self, recorder: dict[str, list[int]], failures: list[dict[str, Any]]) -> None:
        self._bound = _FakeBound(recorder, failures)

    def bind_tools(self, _tools: Any) -> _FakeBound:
        return self._bound


class _FakeEngine:
    def __init__(self, recorder: dict[str, list[int]], failures: list[dict[str, Any]]) -> None:
        self._llm = _FakeLLM(recorder, failures)

    async def get_model(self, _model_id: str) -> _FakeLLM:
        return self._llm

    async def get_model_profile(self, _model_id: str) -> dict[str, int]:
        return {"context_window": 200_000}


class _FakePromptBuilder:
    _last_sent_delta: set[str] | None = None

    async def build(self, _state: Any, _tools: Any, model_key: str | None = None) -> str:  # noqa: ARG002
        return "system"


def _state(epoch: int) -> dict[str, Any]:
    return {
        "messages": [HumanMessage(content="hi")],
        "model_config": {"agent": "test-model"},
        "active_skills": [],
        "iteration": 0,
        "cache_epoch": epoch,
    }


class AgentNodeNextFreeEpochTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        reset_epoch_ledger()

    def tearDown(self) -> None:
        reset_epoch_ledger()

    async def _run(
        self, failures: list[dict[str, Any]], *, epoch: int = _LOCAL
    ) -> tuple[list[int], list[dict[str, Any]], dict[str, Any] | None]:
        recorder: dict[str, list[int]] = {"epochs": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder, failures), tools=[], prompt_builder=_FakePromptBuilder(), skill_registry=None
        )
        proxy = AsyncMock()
        proxy.commit_cache_boundary.side_effect = lambda **kwargs: {
            "persisted": True,
            "cache_epoch": kwargs["final_epoch"],
        }
        capability = current_cache_metadata_capability.set(True)
        thread = current_thread_id.set(_THREAD)
        try:
            with patch("app.security_proxy.RustSecurityProxy", return_value=proxy):
                update = await node(_state(epoch))
        finally:
            current_thread_id.reset(thread)
            current_cache_metadata_capability.reset(capability)
        commits = [call.kwargs for call in proxy.commit_cache_boundary.await_args_list]
        return recorder["epochs"], commits, update

    def _assert_rebased_to(self, commits: list[dict[str, Any]], target: int) -> None:
        self.assertEqual(
            [(c["expected_epoch"], c["final_epoch"]) for c in commits], [(_LOCAL, _LOCAL), (_LOCAL, target)]
        )
        self.assertNotIn("catch_up", commits[0])
        self.assertIs(commits[1]["catch_up"], True)

    async def test_string_next_free_epoch_is_used_directly(self) -> None:
        epochs, commits, update = await self._run([_drift("82")])
        self.assertEqual(epochs, [_LOCAL, 82])
        self.assertEqual(update["cache_epoch"], 82)
        self._assert_rebased_to(commits, 82)
        self.assertEqual(known_epoch(_THREAD), 82)

    async def test_int_next_free_epoch_is_used_directly(self) -> None:
        epochs, commits, _ = await self._run([_drift(82)])
        self.assertEqual(epochs, [_LOCAL, 82])
        self._assert_rebased_to(commits, 82)

    async def test_next_free_epoch_below_local_still_moves_forward(self) -> None:
        epochs, _, _ = await self._run([_drift("5")])
        self.assertEqual(epochs, [_LOCAL, _LOCAL + 1])

    async def test_missing_field_falls_back_to_the_known_maximum(self) -> None:
        note_epoch(_THREAD, 81)  # 本进程早先已经把 81 发给过 DAB
        epochs, commits, _ = await self._run([_drift()])
        self.assertEqual(epochs, [_LOCAL, 82])
        self._assert_rebased_to(commits, 82)

    async def test_invalid_field_is_treated_as_missing(self) -> None:
        epochs, _, _ = await self._run([_drift("abc")])
        self.assertEqual(epochs, [_LOCAL, _LOCAL + 1])

    async def test_rebases_are_capped(self) -> None:
        failures = [_drift() for _ in range(MAX_CACHE_CONFLICT_REBASES + 1)]
        with self.assertRaises(Exception) as raised:
            await self._run(failures, epoch=4)
        self.assertIn("409", str(raised.exception))
        self.assertEqual(known_epoch(_THREAD), 4 + MAX_CACHE_CONFLICT_REBASES)

    async def test_capped_rebases_send_each_epoch_once(self) -> None:
        failures = [_drift() for _ in range(MAX_CACHE_CONFLICT_REBASES)]
        epochs, commits, _ = await self._run(failures, epoch=4)
        self.assertEqual(epochs, [4, 5, 6])
        self.assertEqual([c["final_epoch"] for c in commits], [4, 5, 6])

    async def test_other_threads_do_not_raise_this_threads_target(self) -> None:
        # 子代理 / 别的对话各有各的 namespace：它们的大 epoch 不应把本对话的 rebase 推高。
        note_epoch("subagent-namespace", 500)
        note_epoch("thread-other", 300)
        epochs, _, _ = await self._run([_drift()])
        self.assertEqual(epochs, [_LOCAL, _LOCAL + 1])


if __name__ == "__main__":
    unittest.main()
