"""`tool_call_utils.extract_usage` 单测。

重点锁住 dict 形态的 ``usage_metadata``：LangChain 的 ``usage_metadata`` 是
TypedDict（运行时即 dict），``hasattr(dict, "input_tokens")`` 恒为 False。
旧实现只走 ``hasattr`` 分支，会把流式/非流式回传的真实 usage 静默丢弃、退回
字符估算。这里确保 dict 形态也能被正确取出。
"""

from __future__ import annotations

import unittest
from types import SimpleNamespace

from app.agent.services.tool_call_utils import extract_usage


class ExtractUsageTests(unittest.TestCase):
    def test_dict_usage_metadata_is_extracted(self) -> None:
        resp = SimpleNamespace(
            response_metadata={},
            usage_metadata={
                "input_tokens": 123,
                "output_tokens": 45,
                "total_tokens": 168,
            },
        )
        out = extract_usage(resp)
        self.assertEqual(out, {"input_tokens": 123, "output_tokens": 45, "total_tokens": 168})

    def test_object_usage_metadata_is_extracted(self) -> None:
        usage_meta = SimpleNamespace(input_tokens=7, output_tokens=3, total_tokens=10)
        resp = SimpleNamespace(response_metadata={}, usage_metadata=usage_meta)
        out = extract_usage(resp)
        self.assertEqual(out, {"input_tokens": 7, "output_tokens": 3, "total_tokens": 10})

    def test_dict_usage_metadata_flattens_cache_and_reasoning_details(self) -> None:
        resp = SimpleNamespace(
            response_metadata={},
            usage_metadata={
                "input_tokens": 100,
                "output_tokens": 50,
                "total_tokens": 150,
                "input_token_details": {"cache_read": 8000, "cache_creation": 1200},
                "output_token_details": {"reasoning": 300},
            },
        )
        out = extract_usage(resp)
        self.assertEqual(out["input_tokens"], 100)
        self.assertEqual(out["output_tokens"], 50)
        self.assertEqual(out["cache_read_tokens"], 8000)
        self.assertEqual(out["cache_creation_tokens"], 1200)
        self.assertEqual(out["reasoning_tokens"], 300)

    def test_canonical_usage_in_response_metadata_keeps_flags(self) -> None:
        """DAB 代理挂在 response_metadata["usage"] 的规范 usage 原样返回，口径标记不丢。"""
        canonical = {
            "input_tokens": 100,
            "output_tokens": 50,
            "total_tokens": 150,
            "cache_read_tokens": 8000,
            "cache_creation_tokens": 0,
            "reasoning_tokens": 300,
            "input_tokens_include_cache": True,
        }
        resp = SimpleNamespace(
            response_metadata={"usage": canonical},
            usage_metadata={"input_tokens": 100, "output_tokens": 50, "total_tokens": 150},
        )
        self.assertEqual(extract_usage(resp), canonical)

    def test_response_metadata_usage_takes_priority(self) -> None:
        resp = SimpleNamespace(
            response_metadata={"usage": {"total_tokens": 999}},
            usage_metadata=None,
        )
        self.assertEqual(extract_usage(resp), {"total_tokens": 999})

    def test_empty_usage_metadata_returns_none(self) -> None:
        resp = SimpleNamespace(response_metadata={}, usage_metadata={})
        self.assertIsNone(extract_usage(resp))

    def test_no_usage_returns_none(self) -> None:
        resp = SimpleNamespace(response_metadata={}, usage_metadata=None)
        self.assertIsNone(extract_usage(resp))


if __name__ == "__main__":
    unittest.main()
