"""general-messages 基准 Provider — Anthropic Messages API 完整参考实现。

公开 API：
  * ``GeneralMessagesAdapter``  —— 编排入口
  * ``GeneralMessagesClientFactory`` —— HTTP client 工厂（可替换）
"""

from .client_factory import GeneralMessagesClientFactory
from .llm_adapter import GeneralMessagesAdapter

__all__ = ["GeneralMessagesAdapter", "GeneralMessagesClientFactory"]
