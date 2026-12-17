"""工具基类与 ``@tool``（业务代码统一从这里 import）。

实现在 ``app.primitives._native``（行为以 langchain_core 1.7 为准，由黄金样本锁定）。
"""

from __future__ import annotations

from app.primitives._native.structured_tool import StructuredTool, tool
from app.primitives._native.tools import BaseTool, ToolException

__all__ = ["BaseTool", "StructuredTool", "ToolException", "tool"]
