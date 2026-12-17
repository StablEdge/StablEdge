"""调用 config（业务代码统一从这里 import）。

``ensure_config()`` 无参调用时合并当前调用链的环境 config（工具运行时设置，变量 ``current_tool_config``）。
实现在 ``app.primitives._native.config``。
"""

from __future__ import annotations

from app.primitives._native.config import RunnableConfig, current_tool_config, ensure_config

__all__ = ["RunnableConfig", "current_tool_config", "ensure_config"]
