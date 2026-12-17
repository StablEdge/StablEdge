"""Moonshot Provider — Kimi Chat Completions 兼容协议。

公开 API：
  * ``MoonshotLlmAdapter`` —— 统一 ``/v1/messages`` 入口（``LlmRequest``）
  * ``MoonshotChatCompletionsAdapter`` —— 原生 ``/v1/chat/completions`` 文本网关
  * ``MoonshotClientFactory`` —— HTTP client 工厂（生产复用同一实例）

多模态（image / document / video / Files Upload）首版**不支持**；
参考 ``app/providers/llm/moonshot/docs/7.Files upload.md`` 后续 PR 处理。
"""

from .chat_completions_adapter import MoonshotChatCompletionsAdapter
from .client_factory import MoonshotClientFactory
from .llm_adapter import MoonshotLlmAdapter

__all__ = [
    "MoonshotChatCompletionsAdapter",
    "MoonshotClientFactory",
    "MoonshotLlmAdapter",
]
