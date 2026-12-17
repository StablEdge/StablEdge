"""general-completions 基准 Provider — OpenAI Chat Completions API 完整参考实现。

公开 API：
  * ``GeneralCompletionsAdapter``  —— 编排入口
  * ``GeneralCompletionsClientFactory`` —— HTTP client 工厂（可替换）
"""

from .client_factory import GeneralCompletionsClientFactory
from .llm_adapter import GeneralCompletionsAdapter

__all__ = ["GeneralCompletionsAdapter", "GeneralCompletionsClientFactory"]
