"""general-responses 基准 Provider — OpenAI Responses API 完整参考实现。

公开 API：
  * ``GeneralResponsesAdapter``  —— 编排入口
  * ``GeneralResponsesClientFactory`` —— HTTP client 工厂（可替换）
"""

from .client_factory import GeneralResponsesClientFactory
from .llm_adapter import GeneralResponsesAdapter

__all__ = ["GeneralResponsesAdapter", "GeneralResponsesClientFactory"]
