"""模型输出容器（业务代码统一从这里 import）。

实现在 ``app.primitives._native.outputs``。
"""

from __future__ import annotations

from app.primitives._native.outputs import ChatGeneration, ChatGenerationChunk, ChatResult

__all__ = ["ChatGeneration", "ChatGenerationChunk", "ChatResult"]
