"""DeepSeek Provider — DeepSeek Chat Completions 兼容协议（含 DeepSeek 专属字段）。

公开 API：
  * ``DeepSeekLlmAdapter`` —— 统一 ``/v1/messages`` 入口（``LlmRequest``）
  * ``DeepSeekChatCompletionsAdapter`` —— 原生 ``/v1/chat/completions`` 薄网关
  * ``DeepSeekClientFactory`` —— HTTP client 工厂（生产复用同一实例）

首版**只做 Completions**：上游使用 ``https://api.deepseek.com/chat/completions``，
不消费 DeepSeek 的 ``/anthropic`` 兼容入口，也不集成 Responses / Files / FIM
Completion / Chat Prefix Completion / beta strict endpoint / 显式 KV Cache 控制
开关。统一 ``/v1/messages`` 入口已支持视觉模型的 Base64 / URL 图片；
``document`` / ``video`` 及 Files API 尚未接入。

工程化基线：复制自 ``app/providers/llm/general_completions/``（``LLM工程化规范.md``
§3.2 "复制 + 改差异，非继承"），与 ``general_completions`` 与 ``moonshot`` 之间
**无运行时 import 依赖**。
"""

from .chat_completions_adapter import DeepSeekChatCompletionsAdapter
from .client_factory import DeepSeekClientFactory
from .llm_adapter import DeepSeekLlmAdapter

__all__ = [
    "DeepSeekChatCompletionsAdapter",
    "DeepSeekClientFactory",
    "DeepSeekLlmAdapter",
]
