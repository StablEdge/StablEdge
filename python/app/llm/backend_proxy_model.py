"""P7-6 兼容门面：原 553 行的 LLM proxy 实现已拆入 `app.llm.proxy.*`。

`engine.py::LLMEngine.get_model` 与 `agent_routes.stream_routes` 的历
史 import（`from app.llm.backend_proxy_model import BackendProxyChatModel`
/ `from app.llm.backend_proxy_model import current_conversation_id`）
仍然可用，调用方无需改动。

后续若再做职责重组，请直接改 `app.llm.proxy.*` 子模块；本文件保持零业
务逻辑，只做 wire 兼容。

# Sunset target: P10
# 仅作为 P7-6 + P7-7/PR1-3 的迁移缓冲层。计划在 P10 重新评估外部使用
# 情况后拆掉本文件，让所有调用方直接 import `app.llm.proxy.*` 子模块。
"""

from app.llm.proxy.context import current_conversation_id
from app.llm.proxy.model import BackendProxyChatModel

__all__ = ["BackendProxyChatModel", "current_conversation_id"]
