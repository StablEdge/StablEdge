"""`make_agent_node` 的深度思考开关 + 强度档位绑定行为测试。

覆盖 agent_node 对 ``state["enable_thinking"]`` / ``state["reasoning_effort"]``
的处理：

- 关闭（``False``）→ ``.bind(thinking="disabled")``，忽略强度档位；
- 开启 + 选了档位 → ``.bind(thinking="enabled", reasoning_effort=<id>)``；
- 开启但未选档位 / 缺省 → 不绑定，保持模型默认行为；
- 绑定只产生请求级副本——不污染 ``engine.get_model`` 缓存的模型本体。

用最小 fake 替换 engine / llm / prompt_builder，避免拉起真实后端与重依赖。
"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

import httpx

from app.agent.context.cache_boundary_persist import forget_unpersisted
from app.agent.context.cache_metadata import structure_fingerprint
from app.agent.nodes.agent_node import make_agent_node
from app.llm.proxy.constants import (
    PARAM_REASONING_EFFORT,
    PARAM_THINKING,
    THINKING_DISABLED,
    THINKING_ENABLED,
)
from app.llm.proxy.context import (
    current_cache_epoch,
    current_cache_metadata_capability,
    current_context_meta,
)
from app.primitives.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id
from app.tools.plugin_workspace_tool import plugin_workspace


class _FakeBound:
    """``bind_tools`` 的返回物：记录后续 ``.bind`` 的 kwargs，并能被 ``ainvoke``。"""

    def __init__(self, recorder: dict, bound_kwargs: dict | None = None) -> None:
        self._recorder = recorder
        self.bound_kwargs = bound_kwargs or {}

    def bind(self, **kwargs):
        # 叠加而非覆盖，模拟 LangChain RunnableBinding 的语义。
        merged = {**self.bound_kwargs, **kwargs}
        self._recorder["bind_calls"].append(kwargs)
        return _FakeBound(self._recorder, merged)

    async def ainvoke(self, _messages):
        self._recorder["invoked_bound_kwargs"] = dict(self.bound_kwargs)
        self._recorder["invoked_cache_epoch"] = current_cache_epoch.get()
        self._recorder["invoked_context_meta"] = current_context_meta.get()
        self._recorder["invoked_messages"] = list(_messages)
        return AIMessage(content="ok")


class _FakeLLM:
    """``engine.get_model`` 返回的缓存模型本体；``bind_tools`` 不应被改写。"""

    def __init__(self, recorder: dict) -> None:
        self._recorder = recorder

    def bind_tools(self, _tools):
        self._recorder["bound_tool_names"] = [tool.name for tool in _tools]
        return _FakeBound(self._recorder)


class _FakeEngine:
    def __init__(self, recorder: dict) -> None:
        self._recorder = recorder

    async def get_model(self, _model_id):
        return _FakeLLM(self._recorder)

    async def get_model_profile(self, _model_id):
        # 大上下文窗口 → should_autocompact 必然为 False，跳过压缩分支。
        return {"context_window": 200_000}


class _FakePromptBuilder:
    _last_sent_delta: set[str] | None = None

    async def build(self, _state, _tools, model_key=None):  # noqa: ARG002
        return "system"


def _base_state(
    enable_thinking: bool | None,
    reasoning_effort: str | None = None,
) -> dict:
    state: dict = {
        "messages": [HumanMessage(content="hi")],
        "model_config": {"agent": "test-model"},
        "active_skills": [],
        "iteration": 0,
    }
    if enable_thinking is not None:
        state["enable_thinking"] = enable_thinking
    if reasoning_effort is not None:
        state["reasoning_effort"] = reasoning_effort
    return state


class AgentNodeThinkingBindTests(unittest.IsolatedAsyncioTestCase):
    async def _run(
        self,
        enable_thinking: bool | None,
        reasoning_effort: str | None = None,
    ) -> dict:
        recorder: dict = {"bind_calls": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder),
            tools=[],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )
        await node(_base_state(enable_thinking, reasoning_effort))
        return recorder

    async def test_disabled_binds_thinking_disabled(self) -> None:
        recorder = await self._run(False)
        self.assertIn(
            {PARAM_THINKING: THINKING_DISABLED},
            recorder["bind_calls"],
        )
        # 实际发起调用的副本上确实带了 thinking=disabled。
        self.assertEqual(
            recorder["invoked_bound_kwargs"].get(PARAM_THINKING),
            THINKING_DISABLED,
        )

    async def test_host_persistence_failure_prevents_llm_send(self) -> None:
        recorder: dict = {"bind_calls": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder),
            tools=[],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )
        proxy = AsyncMock()
        proxy.commit_cache_boundary.side_effect = RuntimeError("disk unavailable")
        capability = current_cache_metadata_capability.set(True)
        thread = current_thread_id.set("thread-persist")
        try:
            with patch(
                "app.security_proxy.RustSecurityProxy",
                return_value=proxy,
            ):
                with self.assertRaisesRegex(RuntimeError, "disk unavailable"):
                    await node(_base_state(True))
        finally:
            current_thread_id.reset(thread)
            current_cache_metadata_capability.reset(capability)

        self.assertNotIn("invoked_bound_kwargs", recorder)

    async def test_host_commit_timeout_degrades_and_still_calls_the_llm(self) -> None:
        recorder: dict = {"bind_calls": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder),
            tools=[],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )
        proxy = AsyncMock()
        proxy.commit_cache_boundary.side_effect = httpx.ReadTimeout("timed out")
        capability = current_cache_metadata_capability.set(True)
        thread = current_thread_id.set("thread-commit-timeout")
        try:
            with patch("app.security_proxy.RustSecurityProxy", return_value=proxy):
                await node(_base_state(True))
        finally:
            current_thread_id.reset(thread)
            current_cache_metadata_capability.reset(capability)
            forget_unpersisted("thread-commit-timeout")

        self.assertIn("invoked_bound_kwargs", recorder)

    async def test_disabled_ignores_reasoning_effort(self) -> None:
        # 关闭思考时即使带了档位也只绑定 disabled，不注入 reasoning_effort。
        recorder = await self._run(False, "high")
        self.assertIn(
            {PARAM_THINKING: THINKING_DISABLED},
            recorder["bind_calls"],
        )
        self.assertNotIn(
            PARAM_REASONING_EFFORT,
            recorder["invoked_bound_kwargs"],
        )

    async def test_enabled_with_effort_binds_thinking_and_effort(self) -> None:
        recorder = await self._run(True, "high")
        self.assertIn(
            {PARAM_THINKING: THINKING_ENABLED, PARAM_REASONING_EFFORT: "high"},
            recorder["bind_calls"],
        )
        self.assertEqual(
            recorder["invoked_bound_kwargs"].get(PARAM_THINKING),
            THINKING_ENABLED,
        )
        self.assertEqual(
            recorder["invoked_bound_kwargs"].get(PARAM_REASONING_EFFORT),
            "high",
        )

    async def test_enabled_without_effort_does_not_bind(self) -> None:
        recorder = await self._run(True)
        self.assertEqual(recorder["bind_calls"], [])
        self.assertNotIn(PARAM_THINKING, recorder["invoked_bound_kwargs"])
        self.assertNotIn(PARAM_REASONING_EFFORT, recorder["invoked_bound_kwargs"])

    async def test_default_missing_does_not_bind_thinking(self) -> None:
        # 缺省（旧前端 / 旧请求未带该字段）等价于开启且未选档位，保持现状不绑定。
        recorder = await self._run(None)
        self.assertEqual(recorder["bind_calls"], [])
        self.assertNotIn(PARAM_THINKING, recorder["invoked_bound_kwargs"])

    async def test_plugin_evidence_requirement_forces_workspace_tool(self) -> None:
        recorder: dict = {"bind_calls": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder),
            tools=[plugin_workspace],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )
        state = _base_state(True)
        # 惰性门语义：只有证据链断在半路（这里是 invoke 后未验证快照）才强制
        # tool_choice 补链；空 tool_results 的新一轮不再被强制。
        state.update(
            {
                "plugin_bindings": [{"instance_id": "instance-1"}],
                "tool_results": [
                    {
                        "tool_call_id": "call-1",
                        "tool_name": "plugin_workspace",
                        "tool_input": {"action": "invoke_action"},
                        "output": '{"accepted":true,"applied":true}',
                        "success": True,
                        "duration_ms": 1,
                    }
                ],
            }
        )
        await node(state)
        self.assertEqual(
            recorder["invoked_bound_kwargs"].get("tool_choice"),
            {
                "type": "function",
                "function": {"name": "plugin_workspace"},
            },
        )

    async def test_structure_change_bumps_epoch_before_llm_call(self) -> None:
        recorder: dict = {"bind_calls": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder),
            tools=[],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )
        state = _base_state(True)
        state.update(
            {
                "cache_epoch": 5,
                "scope_fingerprint": "sha256:scope",
                "structure_fingerprint": structure_fingerprint(
                    system_content="old-system",
                    model_key="test-model",
                    scope_fingerprint="sha256:scope",
                    invoked_skills={},
                    skill_allowed_tools=[],
                    tools=[],
                ),
            }
        )

        update = await node(state)

        self.assertEqual(recorder["invoked_cache_epoch"], 6)
        self.assertEqual(update["cache_epoch"], 6)
        self.assertEqual(
            recorder["invoked_context_meta"]["structure_fingerprint"],
            update["structure_fingerprint"],
        )

    async def test_pending_preflight_boundary_suppresses_only_first_structure_bump(self) -> None:
        recorder: dict = {"bind_calls": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder),
            tools=[],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )
        state = _base_state(True)
        state.update(
            {
                "cache_epoch": 6,
                "cache_boundary_reasons": ["mode_signature_changed"],
                "cache_epoch_announced": False,
                "scope_fingerprint": "sha256:scope",
                "structure_fingerprint": structure_fingerprint(
                    system_content="old-system",
                    model_key="test-model",
                    scope_fingerprint="sha256:scope",
                    invoked_skills={},
                    skill_allowed_tools=[],
                    tools=[],
                ),
            }
        )

        update = await node(state)

        self.assertEqual(recorder["invoked_cache_epoch"], 6)
        self.assertEqual(update["cache_epoch"], 6)
        self.assertTrue(update["cache_epoch_announced"])

    async def test_consumed_preflight_boundary_allows_later_structure_bump(self) -> None:
        recorder: dict = {"bind_calls": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder),
            tools=[],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )
        state = _base_state(True)
        state.update(
            {
                "cache_epoch": 6,
                # 请求级原因会保留到图结束；首个 Agent 节点发布 epoch 后，
                # 后续 skill(load) 等独立结构边界必须仍能继续推进。
                "cache_boundary_reasons": ["mode_signature_changed"],
                "cache_epoch_announced": True,
                "scope_fingerprint": "sha256:scope",
                "structure_fingerprint": structure_fingerprint(
                    system_content="old-system",
                    model_key="test-model",
                    scope_fingerprint="sha256:scope",
                    invoked_skills={},
                    skill_allowed_tools=[],
                    tools=[],
                ),
            }
        )

        update = await node(state)

        self.assertEqual(recorder["invoked_cache_epoch"], 7)
        self.assertEqual(update["cache_epoch"], 7)

    async def test_subagent_catalog_keeps_stable_position_across_tool_iteration(self) -> None:
        recorder: dict = {"bind_calls": []}
        node = make_agent_node(
            engine=_FakeEngine(recorder),
            tools=[],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )
        catalog = SystemMessage(content="<available_subagents>[]</available_subagents>")
        first_state = _base_state(True)
        first_state["cache_epoch"] = 5

        with patch(
            "app.agent.nodes.agent_node._available_subagents_message",
            new=AsyncMock(return_value=catalog),
        ):
            first_update = await node(first_state)
            self.assertEqual(
                [message.content for message in recorder["invoked_messages"]],
                ["system", catalog.content, "hi"],
            )

            second_state = {
                **first_state,
                "messages": [
                    HumanMessage(content="hi"),
                    AIMessage(content="calling todo"),
                    ToolMessage(content="Todo list updated", tool_call_id="call-todo"),
                ],
                "cache_epoch": first_update["cache_epoch"],
                "cache_snapshot": first_update["cache_snapshot"],
                "structure_fingerprint": first_update["structure_fingerprint"],
                "cache_epoch_announced": True,
                "iteration": 1,
            }
            second_update = await node(second_state)

        self.assertEqual(
            [message.content for message in recorder["invoked_messages"]],
            ["system", catalog.content, "hi", "calling todo", "Todo list updated"],
        )
        self.assertEqual(second_update["cache_epoch"], first_update["cache_epoch"])

    async def test_tools_are_sorted_before_real_bind(self) -> None:
        recorder: dict = {"bind_calls": []}

        def sample(value: str) -> str:
            return value

        node = make_agent_node(
            engine=_FakeEngine(recorder),
            tools=[
                StructuredTool.from_function(sample, name="zeta", description="z"),
                StructuredTool.from_function(sample, name="alpha", description="a"),
            ],
            prompt_builder=_FakePromptBuilder(),
            skill_registry=None,
        )

        await node(_base_state(True))

        self.assertEqual(recorder["bound_tool_names"], ["alpha", "zeta"])


if __name__ == "__main__":
    unittest.main()
