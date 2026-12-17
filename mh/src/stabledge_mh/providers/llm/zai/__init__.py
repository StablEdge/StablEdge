"""ZAI Provider — 智谱 GLM OpenAI Chat Completions 兼容协议实现。

公开 API：
  * ``ZaiLlmAdapter`` —— 编排入口（generate / generate_stream），承接 ``/v1/messages``
  * ``ZAIClientFactory`` —— HTTP client 工厂（可替换以注入测试 mock）
  * ``ZAIChatCompletionsAdapter`` —— 网关 ``/v1/chat/completions`` 薄入口

ZAI ``base_url=https://open.bigmodel.cn/api/paas/v4/`` 与 ``/chat/completions`` 与
OpenAI Chat Completions wire 完全兼容；本仓库直接 HTTP 调用，不依赖 zai SDK。
"""

from .chat_completions_adapter import ZAIChatCompletionsAdapter
from .client_factory import ZAIClientFactory
from .llm_adapter import ZaiLlmAdapter

__all__ = ["ZAIChatCompletionsAdapter", "ZAIClientFactory", "ZaiLlmAdapter"]
