"""按调用判定"只读"：整工具口径 + 合并领域工具的动作口径。

整工具只读集合 ``READONLY_TOOLS`` 与动作只读表 ``READONLY_ACTIONS`` 各有单一来源，这里
只负责把两者按调用拼起来，不另起清单：

1. 合并领域工具（text_file / memory / conversation / office / browser / terminal 等，含旧
   细粒度名与延迟调用）先按 ``READONLY_ACTIONS`` 看动作——``conversation`` 虽在
   ``READONLY_TOOLS`` 里，``send`` / ``reply`` / ``create`` 仍是写；
2. ``subagent_tool`` 不进 ``READONLY_TOOLS``（理由见 ``mode_policy``），只有
   ``SUBAGENT_READONLY_ACTIONS`` 里的查看动作算只读；
3. 其余工具看是否整体在 ``READONLY_TOOLS`` 里。

注意这是**权限**口径，不是并发口径：``PARALLEL_SAFE_ACTIONS`` 表达的是能否同时跑，
两者不能互相顶替。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.services.mode_policy import READONLY_TOOLS
from app.agent.services.tool_protocol import READONLY_ACTIONS, canonical_tool_identity
from app.tools.delegate_constants import SUBAGENT_READONLY_ACTIONS, SUBAGENT_TOOL_NAME


def is_readonly_call(tool_name: str, tool_input: Mapping[str, Any] | None = None) -> bool:
    """这次调用是否只读（不写工作区、不改外部状态、不派发子代理）。"""
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    if canonical_name in READONLY_ACTIONS:
        return action in READONLY_ACTIONS[canonical_name]
    if canonical_name == SUBAGENT_TOOL_NAME:
        return action in SUBAGENT_READONLY_ACTIONS
    return canonical_name in READONLY_TOOLS
