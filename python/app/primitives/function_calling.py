"""工具 → OpenAI function calling 格式（业务代码统一从这里 import）。

实现在 ``app.primitives._native.tool_schema``。
"""

from __future__ import annotations

from app.primitives._native.tool_schema import convert_to_function_schema, convert_to_tool_schema

__all__ = ["convert_to_function_schema", "convert_to_tool_schema"]
