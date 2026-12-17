"""`tokens.normalize_wire_usage` / `context_tokens_from_usage` / `token_count_with_estimation` 单测。

锁住"占用只认一个总 token"的口径：
  1. DAB 权威总量（``charge.total_tokens`` / wire ``usage.total_tokens``）优先；
  2. 否则按 ``input_tokens_include_cache`` / ``output_tokens_include_reasoning`` 决定
     是否把 cache / reasoning 补进占用；
  3. 标记缺失时才退回 Anthropic 口径的五轴相加。

生产回归数字：后台 343,027，旧逻辑 Desktop 显示 683,997
（= 343,027 + cache_read 340,122 + reasoning 848）。
"""

from __future__ import annotations

import unittest

from app.agent.context.tokens import (
    USAGE_FLAG_INPUT_INCLUDES_CACHE,
    USAGE_FLAG_OUTPUT_INCLUDES_REASONING,
    USAGE_FLAG_TOTAL_AUTHORITATIVE,
    context_tokens_from_usage,
    estimate_messages_tokens,
    normalize_wire_usage,
    token_count_with_estimation,
)
from app.primitives.messages import AIMessage, HumanMessage

# 生产核对的那组数字（DeepSeek / OpenAI 口径：input 含缓存、output 含推理）。
_PROD_TOTAL = 343_027
_PROD_CACHE_READ = 340_122
_PROD_REASONING = 848
_PROD_OUTPUT = 2_905
_PROD_INPUT = _PROD_TOTAL - _PROD_OUTPUT


class ContextTokensFromUsageTests(unittest.TestCase):
    def test_flags_missing_falls_back_to_anthropic_five_axis_sum(self) -> None:
        """没有口径标记（旧消息 / 非 DAB 模型）时保持保守：缓存与 reasoning 都补进占用。"""
        usage = {
            "input_tokens": 100,
            "output_tokens": 50,
            "cache_read_tokens": 8000,
            "cache_creation_tokens": 1200,
            "reasoning_tokens": 300,
        }
        # 100 + 8000 + 1200 + 50 + 300
        self.assertEqual(context_tokens_from_usage(usage), 9650)

    def test_include_cache_true_does_not_double_count_cache_or_reasoning(self) -> None:
        """生产回归：DAB 明示 input 含缓存，占用必须等于后台总量，而不是 683,997。"""
        usage = {
            "input_tokens": _PROD_INPUT,
            "output_tokens": _PROD_OUTPUT,
            "total_tokens": _PROD_INPUT + _PROD_OUTPUT,
            "cache_read_tokens": _PROD_CACHE_READ,
            "cache_creation_tokens": 0,
            "reasoning_tokens": _PROD_REASONING,
            USAGE_FLAG_INPUT_INCLUDES_CACHE: True,
        }
        self.assertEqual(context_tokens_from_usage(usage), _PROD_TOTAL)
        self.assertNotEqual(context_tokens_from_usage(usage), _PROD_TOTAL + _PROD_CACHE_READ + _PROD_REASONING)

    def test_include_cache_false_adds_cache_but_honours_reasoning_flag(self) -> None:
        """Anthropic：input 不含缓存 → 补 cache；reasoning 标记明示已含在 output 时不再加。"""
        usage = {
            "input_tokens": 100,
            "output_tokens": 50,
            "cache_read_tokens": 8000,
            "cache_creation_tokens": 1200,
            "reasoning_tokens": 300,
            USAGE_FLAG_INPUT_INCLUDES_CACHE: False,
            USAGE_FLAG_OUTPUT_INCLUDES_REASONING: True,
        }
        self.assertEqual(context_tokens_from_usage(usage), 100 + 8000 + 1200 + 50)

    def test_include_cache_false_without_reasoning_flag_adds_reasoning(self) -> None:
        usage = {
            "input_tokens": 100,
            "output_tokens": 50,
            "cache_read_tokens": 8000,
            "reasoning_tokens": 300,
            USAGE_FLAG_INPUT_INCLUDES_CACHE: False,
        }
        self.assertEqual(context_tokens_from_usage(usage), 100 + 8000 + 50 + 300)

    def test_authoritative_total_wins_over_component_sum(self) -> None:
        """DAB 给了权威总量就直接用，不再用五轴自己拼。"""
        usage = {
            "input_tokens": 100,
            "output_tokens": 50,
            "total_tokens": 9000,
            "cache_read_tokens": 8000,
            "reasoning_tokens": 300,
            USAGE_FLAG_TOTAL_AUTHORITATIVE: True,
        }
        self.assertEqual(context_tokens_from_usage(usage), 9000)

    def test_local_total_is_not_treated_as_authoritative(self) -> None:
        """``total_tokens`` 没有权威标记时只是本地 input+output 兜底，不得覆盖口径推导。"""
        usage = {
            "input_tokens": 100,
            "output_tokens": 50,
            "total_tokens": 150,
            "cache_read_tokens": 8000,
        }
        self.assertEqual(context_tokens_from_usage(usage), 8150)

    def test_no_cache_no_reasoning_is_input_plus_output(self) -> None:
        usage = {"input_tokens": 100, "output_tokens": 50}
        self.assertEqual(context_tokens_from_usage(usage), 150)

    def test_falls_back_to_total_when_no_components(self) -> None:
        usage = {"total_tokens": 777}
        self.assertEqual(context_tokens_from_usage(usage), 777)

    def test_flags_missing_but_cache_is_subset_of_input_does_not_double_count(self) -> None:
        """2026-09-16 生产：后台 83.1K，前端曾显示 165,727。

        DAB / extract_usage 丢了 include_cache 标记，但 cache_read 已是 input 的子集；
        再按五轴相加会把占用翻倍。
        """
        usage = {
            "input_tokens": 82_716,
            "output_tokens": 349,
            "total_tokens": 165_727,
            "cache_read_tokens": 82_535,
            "cache_creation_tokens": 0,
            "reasoning_tokens": 127,
        }
        self.assertEqual(context_tokens_from_usage(usage), 82_716 + 349)
        self.assertNotEqual(context_tokens_from_usage(usage), 165_727)

    def test_inflated_authoritative_total_is_ignored_when_cache_already_in_input(self) -> None:
        """DAB 把五轴之和标成权威 total 时，不能压过 input+output。"""
        usage = {
            "input_tokens": 82_716,
            "output_tokens": 349,
            "total_tokens": 165_727,
            "cache_read_tokens": 82_535,
            "reasoning_tokens": 127,
            USAGE_FLAG_TOTAL_AUTHORITATIVE: True,
        }
        self.assertEqual(context_tokens_from_usage(usage), 82_716 + 349)

    def test_integer_include_cache_flag_is_honoured(self) -> None:
        usage = {
            "input_tokens": 100,
            "output_tokens": 20,
            "cache_read_tokens": 80,
            USAGE_FLAG_INPUT_INCLUDES_CACHE: 1,
        }
        self.assertEqual(context_tokens_from_usage(usage), 120)

    def test_cache_dominates_when_flag_missing(self) -> None:
        """无标记 + 有缓存：占用远大于 input_tokens——这是旧逻辑低估 Anthropic 的根因。"""
        usage = {"input_tokens": 20, "output_tokens": 10, "cache_read_tokens": 50000}
        self.assertEqual(context_tokens_from_usage(usage), 50030)


class NormalizeWireUsageTests(unittest.TestCase):
    def test_openai_wire_shape_with_flags(self) -> None:
        wire = {
            "prompt_tokens": _PROD_INPUT,
            "completion_tokens": _PROD_OUTPUT,
            "cache_read_tokens": _PROD_CACHE_READ,
            "reasoning_tokens": _PROD_REASONING,
            "input_tokens_include_cache": True,
        }
        usage = normalize_wire_usage(wire)
        assert usage is not None
        self.assertEqual(usage["input_tokens"], _PROD_INPUT)
        self.assertEqual(usage["output_tokens"], _PROD_OUTPUT)
        self.assertEqual(usage["cache_read_tokens"], _PROD_CACHE_READ)
        self.assertEqual(usage["cache_creation_tokens"], 0)
        self.assertEqual(usage["reasoning_tokens"], _PROD_REASONING)
        self.assertIs(usage[USAGE_FLAG_INPUT_INCLUDES_CACHE], True)
        self.assertNotIn(USAGE_FLAG_TOTAL_AUTHORITATIVE, usage)
        # 本地兜底 total 就是 input + output；归一后等于后台总量。
        self.assertEqual(usage["total_tokens"], _PROD_TOTAL)
        self.assertEqual(context_tokens_from_usage(usage), _PROD_TOTAL)

    def test_charge_total_is_authoritative(self) -> None:
        wire = {"prompt_tokens": 12, "completion_tokens": 18}
        usage = normalize_wire_usage(wire, charge={"total_tokens": 30, "amount": "0.08"})
        assert usage is not None
        self.assertEqual(usage["total_tokens"], 30)
        self.assertIs(usage[USAGE_FLAG_TOTAL_AUTHORITATIVE], True)

    def test_wire_total_is_authoritative_when_charge_absent(self) -> None:
        wire = {"prompt_tokens": 100, "completion_tokens": 50, "cache_read_tokens": 8000, "total_tokens": 8150}
        usage = normalize_wire_usage(wire)
        assert usage is not None
        self.assertIs(usage[USAGE_FLAG_TOTAL_AUTHORITATIVE], True)
        self.assertEqual(context_tokens_from_usage(usage), 8150)

    def test_flags_can_come_from_event_top_level(self) -> None:
        event = {
            "type": "done",
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "cache_read_tokens": 7},
            "input_tokens_include_cache": True,
        }
        usage = normalize_wire_usage(event["usage"], flags_source=event)
        assert usage is not None
        self.assertIs(usage[USAGE_FLAG_INPUT_INCLUDES_CACHE], True)
        self.assertEqual(context_tokens_from_usage(usage), 15)

    def test_missing_flags_are_not_written(self) -> None:
        usage = normalize_wire_usage({"prompt_tokens": 10, "completion_tokens": 5})
        assert usage is not None
        self.assertNotIn(USAGE_FLAG_INPUT_INCLUDES_CACHE, usage)
        self.assertNotIn(USAGE_FLAG_OUTPUT_INCLUDES_REASONING, usage)

    def test_inflated_wire_total_is_not_authoritative(self) -> None:
        """wire total = 五轴之和且 cache ⊆ input 时，不能标权威；占用用 input+output。"""
        wire = {
            "prompt_tokens": 82_716,
            "completion_tokens": 349,
            "cache_read_tokens": 82_535,
            "reasoning_tokens": 127,
            "total_tokens": 165_727,
        }
        usage = normalize_wire_usage(wire)
        assert usage is not None
        self.assertNotIn(USAGE_FLAG_TOTAL_AUTHORITATIVE, usage)
        self.assertEqual(usage["total_tokens"], 82_716 + 349)
        self.assertEqual(context_tokens_from_usage(usage), 82_716 + 349)

    def test_integer_flag_from_wire(self) -> None:
        usage = normalize_wire_usage(
            {
                "prompt_tokens": 100,
                "completion_tokens": 20,
                "cache_read_tokens": 80,
                "input_tokens_include_cache": 1,
            }
        )
        assert usage is not None
        self.assertIs(usage[USAGE_FLAG_INPUT_INCLUDES_CACHE], True)
        self.assertEqual(context_tokens_from_usage(usage), 120)

    def test_all_zero_or_invalid_returns_none(self) -> None:
        self.assertIsNone(normalize_wire_usage(None))
        self.assertIsNone(normalize_wire_usage("bad"))
        self.assertIsNone(normalize_wire_usage({"prompt_tokens": 0, "completion_tokens": 0}))


class TokenCountWithEstimationTests(unittest.TestCase):
    def test_uses_normalized_anchor_plus_new_message_estimate(self) -> None:
        messages = [
            HumanMessage(content="hi"),
            AIMessage(content="answer"),
            HumanMessage(content="follow up question here"),
        ]
        usage = {
            "input_tokens": 1000,
            "output_tokens": 200,
            "cache_read_tokens": 5000,
        }
        # anchor 指向 index=1 的 AIMessage；之后只估算 index=2 的新消息。
        new_estimate = estimate_messages_tokens(messages[2:])
        expected = (1000 + 5000 + 200) + new_estimate
        self.assertEqual(
            token_count_with_estimation(messages, usage, last_usage_message_index=1),
            expected,
        )

    def test_anchor_follows_include_cache_flag(self) -> None:
        """autocompact 锚点与用量环同源：OpenAI 口径下不会因缓存翻倍提前压缩。"""
        messages = [HumanMessage(content="hi"), AIMessage(content="answer")]
        usage = {
            "input_tokens": 1000,
            "output_tokens": 200,
            "cache_read_tokens": 5000,
            USAGE_FLAG_INPUT_INCLUDES_CACHE: True,
        }
        self.assertEqual(token_count_with_estimation(messages, usage, last_usage_message_index=1), 1200)

    def test_falls_back_to_full_estimate_without_usage(self) -> None:
        messages = [HumanMessage(content="hi"), AIMessage(content="answer")]
        self.assertEqual(
            token_count_with_estimation(messages, None, -1),
            estimate_messages_tokens(messages),
        )


if __name__ == "__main__":
    unittest.main()
