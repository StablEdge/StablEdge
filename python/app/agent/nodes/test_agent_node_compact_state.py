"""`_build_state_update` 压缩分支的状态替换回归测试。

锁死「进入上下文压缩后每轮重复压缩」的根因修复：``messages`` 字段用
``add_messages`` reducer（追加语义），压缩后直接返回短列表只会被 append 到
旧全量历史后面——旧历史从不消失，下一轮 ``should_autocompact`` 仍看到超大
上下文，循环每轮重压缩。修复后压缩分支必须返回 ``RemoveMessage(REMOVE_ALL_MESSAGES)``
先清空，使经 reducer 合并后的真实 state 只剩压缩产物 + 本轮回复。
"""

from __future__ import annotations

import unittest

from app.agent.graph import _should_continue
from app.agent.llm_retry import LLMRetryExhausted
from app.agent.model_recovery import (
    build_recoverable_compact_update,
    recoverable_failure_payload,
)
from app.agent.nodes.agent_node import _build_state_update
from app.agent.runtime.reducers import REMOVE_ALL_MESSAGES, add_messages
from app.primitives.messages import AIMessage, HumanMessage, RemoveMessage


def _old_history() -> list:
    """模拟压缩前已堆积的超大旧历史。"""
    return [
        HumanMessage(content="旧的第一个问题" + "x" * 5_000),
        AIMessage(content="旧的第一个回答" + "y" * 5_000),
        HumanMessage(content="旧的第二个问题" + "z" * 5_000),
    ]


def _compacted_messages() -> list:
    """模拟 build_post_compact_messages 成功路径产物。"""
    return [
        HumanMessage(content="This conversation was compacted ... Handoff State: 继续修复登录 bug"),
    ]


def _joined(messages: list) -> str:
    return "\n".join(m.content if isinstance(m.content, str) else str(m.content) for m in messages)


class BuildStateUpdateCompactTests(unittest.TestCase):
    def test_compacted_branch_emits_remove_all_sentinel(self) -> None:
        resp = AIMessage(content="压缩后的新回复")
        update = _build_state_update(
            resp,
            current_messages=_compacted_messages(),
            compacted=True,
            iteration=3,
        )

        first = update["messages"][0]
        self.assertIsInstance(first, RemoveMessage)
        self.assertEqual(first.id, REMOVE_ALL_MESSAGES)

    def test_reducer_drops_old_history_keeps_summary(self) -> None:
        resp = AIMessage(content="压缩后的新回复")
        update = _build_state_update(
            resp,
            current_messages=_compacted_messages(),
            compacted=True,
            iteration=3,
        )

        # 经 add_messages 合并：RemoveMessage 哨兵先清空旧历史，再追加压缩产物。
        merged = add_messages(_old_history(), update["messages"])
        joined = _joined(merged)

        # 旧历史内容必须彻底消失（否则下一轮仍触发压缩 → 死循环）。
        self.assertNotIn("旧的第一个问题", joined)
        self.assertNotIn("旧的第二个问题", joined)
        # 压缩产物与本轮回复必须保留。
        self.assertIn("Handoff State", joined)
        self.assertIn("压缩后的新回复", joined)
        # 合并后真实 state 只剩压缩产物 + resp（哨兵被 reducer 消费、不留存）。
        self.assertEqual(len(merged), len(_compacted_messages()) + 1)

    def test_usage_anchor_index_aligns_with_compacted_state(self) -> None:
        # 本轮回传 usage 时，锚点索引必须指向「清空后」真实 state 的末位，
        # 而不是旧长列表里的错误位置（错位会把旧历史当作锚点后新增重复计入）。
        resp = AIMessage(
            content="压缩后的新回复",
            usage_metadata={"input_tokens": 100, "output_tokens": 20, "total_tokens": 120},
        )
        compacted = _compacted_messages()
        update = _build_state_update(
            resp,
            current_messages=compacted,
            compacted=True,
            iteration=3,
        )

        merged = add_messages(_old_history(), update["messages"])
        # 索引应正好落在合并后列表的最后一条（resp）。
        self.assertEqual(update["last_usage_message_index"], len(merged) - 1)
        self.assertEqual(update["last_usage_message_index"], len(compacted))

    def test_non_compacted_branch_is_plain_append(self) -> None:
        # 非压缩轮保持原行为：只回传本轮 resp，由 reducer 追加。
        resp = AIMessage(content="普通回复")
        update = _build_state_update(
            resp,
            current_messages=_old_history(),
            compacted=False,
            iteration=1,
        )
        self.assertEqual(update["messages"], [resp])
        self.assertFalse(
            any(isinstance(m, RemoveMessage) for m in update["messages"]),
        )

    def test_recoverable_failure_commits_summary_without_fake_reply(self) -> None:
        compacted = _compacted_messages()
        update = build_recoverable_compact_update(compacted, iteration=3)
        merged = add_messages(_old_history(), update["messages"])
        joined = _joined(merged)
        self.assertNotIn("旧的第一个问题", joined)
        self.assertIn("Handoff State", joined)
        self.assertEqual(merged, compacted)
        self.assertEqual(update["iteration"], 4)
        self.assertTrue(update["recoverable_model_failure"])
        self.assertEqual(
            _should_continue(
                {
                    "messages": merged,
                    "harness": True,
                    "recoverable_model_failure": True,
                }
            ),
            "end",
        )

    def test_recovery_payload_keeps_explicit_model_without_auto_route_reason(self) -> None:
        exc = LLMRetryExhausted(
            TimeoutError("timed out"),
            source="agent",
            thread_id="thread-1",
            model_key="model-a",
            retries=3,
        )
        payload = recoverable_failure_payload(
            exc,
            thread_id="thread-1",
            model_key="model-a",
        )
        self.assertEqual(payload["model_key"], "model-a")
        self.assertFalse(payload["fallback_attempted"])
        self.assertEqual(payload["fallback_reason"], "no_fallback_candidate")
        self.assertNotIn("auto_route_unknown", str(payload))

    def test_recovery_payload_reports_real_fallback_attempts(self) -> None:
        exc = LLMRetryExhausted(
            TimeoutError("timed out"),
            source="agent",
            thread_id="thread-1",
            model_key="model-b",
            retries=3,
        )
        exc._stabledge_failover_tried = ["model-b"]
        payload = recoverable_failure_payload(exc, thread_id="thread-1", model_key="model-b")
        self.assertTrue(payload["fallback_attempted"])
        self.assertEqual(payload["fallback_models"], ["model-b"])
        self.assertEqual(payload["fallback_reason"], "fallback_models_exhausted")


if __name__ == "__main__":
    unittest.main()
