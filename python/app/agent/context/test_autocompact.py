"""autocompact 比例阈值单测（问题 2）：85% 触发、熔断、边界。"""

from __future__ import annotations

import unittest

from app.agent.context.autocompact import get_autocompact_threshold, should_autocompact
from app.agent.context.config import (
    AUTOCOMPACT_TRIGGER_RATIO,
    MAX_CONSECUTIVE_COMPACT_FAILURES,
)
from app.primitives.messages import HumanMessage


class AutocompactThresholdTests(unittest.TestCase):
    def test_threshold_is_ratio_of_window(self) -> None:
        self.assertEqual(get_autocompact_threshold(200_000), int(200_000 * AUTOCOMPACT_TRIGGER_RATIO))
        self.assertEqual(get_autocompact_threshold(1_000_000), int(1_000_000 * AUTOCOMPACT_TRIGGER_RATIO))

    def test_small_window_scales_instead_of_going_negative(self) -> None:
        # 旧固定 13_000 预留在 8K 窗口下阈值为负（永远触发）；比例口径下仍为正。
        self.assertEqual(get_autocompact_threshold(8_000), int(8_000 * AUTOCOMPACT_TRIGGER_RATIO))
        self.assertGreater(get_autocompact_threshold(8_000), 0)

    def test_should_autocompact_above_threshold(self) -> None:
        window = 1_000
        threshold = get_autocompact_threshold(window)
        # CHARS_PER_TOKEN=3：构造估算 token 超过阈值的消息。
        messages = [HumanMessage(content="x" * (threshold * 3 + 300))]
        self.assertTrue(should_autocompact(messages, context_window=window))

    def test_should_not_autocompact_below_threshold(self) -> None:
        messages = [HumanMessage(content="short")]
        self.assertFalse(should_autocompact(messages, context_window=200_000))

    def test_circuit_breaker_blocks_compaction(self) -> None:
        window = 1_000
        threshold = get_autocompact_threshold(window)
        messages = [HumanMessage(content="x" * (threshold * 3 + 300))]
        self.assertFalse(
            should_autocompact(
                messages,
                context_window=window,
                consecutive_failures=MAX_CONSECUTIVE_COMPACT_FAILURES,
            )
        )


if __name__ == "__main__":
    unittest.main()
