"""agent 节点为压缩准备的主请求前缀：内容与不压缩时本次要发的请求一致，缓存键身份正确。"""

from __future__ import annotations

import asyncio
import unittest

from app.agent.context_fork import FrozenParentRequest
from app.agent.nodes.agent_node_fork import main_cache_namespace, main_prefix_request
from app.llm.proxy.context import (
    REQUEST_PURPOSE_SUBAGENT,
    CacheAffinityBinding,
    current_cache_affinity,
    current_conversation_id,
    current_request_purpose,
)
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage

_LLM = object()


def _frozen(*, forced: bool = False) -> tuple[FrozenParentRequest, list]:
    history = [HumanMessage(content="hi", id="u1")]
    response = AIMessage(content="", tool_calls=[{"name": "grep", "args": {}, "id": "c1"}], id="a1")
    frozen = FrozenParentRequest(
        thread_id="t",
        model_id="m",
        llm_with_tools=_LLM,
        enriched_tools=[],
        system_content="PARENT SYSTEM",
        history=history,
        wire_history=[*history],
        catalog_message=None,
        snapshot_inputs={"system_content": "PARENT SYSTEM", "tools": [], "model_key": "m"},
        response=response,
        conversation_id="parent",
        cache_epoch=4,
        compact_trigger_ratio=0.85,
        forced_tool_choice=forced,
    )
    messages = [*history, response, ToolMessage(content="ok", tool_call_id="c1")]
    return frozen, messages


def _build(frozen: FrozenParentRequest, messages: list, *, namespace: str | None, epoch: int):
    return asyncio.run(
        main_prefix_request(
            frozen,
            None,
            [],
            None,
            {},
            messages,
            "m",
            None,
            None,
            cache_namespace=namespace,
            cache_epoch=epoch,
        )
    )


class MainPrefixRequestTests(unittest.TestCase):
    def test_reuses_the_request_that_would_be_sent(self) -> None:
        frozen, messages = _frozen()
        request = _build(frozen, messages, namespace="child", epoch=3)
        self.assertIs(request.llm, _LLM)
        self.assertEqual(request.system_content, "PARENT SYSTEM")
        self.assertEqual(request.wire_history, messages)
        self.assertEqual((request.affinity_conversation_id, request.affinity_epoch), ("child", 3))
        self.assertFalse(request.forced_tool_choice)

    def test_inherited_cache_key_is_followed_in_the_first_epoch(self) -> None:
        frozen, messages = _frozen(forced=True)
        token = current_cache_affinity.set(CacheAffinityBinding("child", "parent", 4))
        try:
            request = _build(frozen, messages, namespace="child", epoch=1)
        finally:
            current_cache_affinity.reset(token)
        self.assertEqual((request.affinity_conversation_id, request.affinity_epoch), ("parent", 4))
        self.assertTrue(request.forced_tool_choice)

    def test_namespace_follows_the_agent_node_and_is_unknown_for_purposed_calls(self) -> None:
        token = current_conversation_id.set("conv")
        try:
            self.assertEqual(main_cache_namespace("", "t"), "conv")
            self.assertEqual(main_cache_namespace("inst", "t"), "inst")
            purpose = current_request_purpose.set(REQUEST_PURPOSE_SUBAGENT)
            try:
                self.assertIsNone(main_cache_namespace("inst", "t"))
            finally:
                current_request_purpose.reset(purpose)
        finally:
            current_conversation_id.reset(token)


if __name__ == "__main__":
    unittest.main()
