"""MiniMax Provider — MiniMax Chat Completions 兼容协议。

公开 API：
  * ``MiniMaxChatCompletionsAdapter`` —— 原生 ``/v1/chat/completions`` 文本网关
  * ``MiniMaxClientFactory`` —— HTTP client 工厂（生产复用同一实例）

首版**只做 Completions**：上游使用 ``https://api.minimaxi.com/v1/chat/completions``，
不集成 Responses / Files / 多模态。多模态与上述能力作为独立 PR 跟进。
"""
from .chat_completions_adapter import MiniMaxChatCompletionsAdapter
from .client_factory import MiniMaxClientFactory
from .messages_adapter import MiniMaxMessagesAdapter

__all__ = [
    "MiniMaxChatCompletionsAdapter",
    "MiniMaxClientFactory",
    "MiniMaxMessagesAdapter",
]
