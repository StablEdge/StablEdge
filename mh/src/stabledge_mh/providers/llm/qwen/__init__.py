"""Qwen Provider — DashScope OpenAI Chat Completions 兼容协议实现。

公开 API：
  * ``QwenLlmAdapter`` —— 编排入口（generate / generate_stream）
  * ``QwenClientFactory`` —— HTTP client 工厂（可替换以注入测试 mock）
"""

from .client_factory import QwenClientFactory
from .llm_adapter import QwenLlmAdapter

__all__ = ["QwenClientFactory", "QwenLlmAdapter"]
