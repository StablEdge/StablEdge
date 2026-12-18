"""subagent_tool 的 action 取值：参数 schema 里手写的 Literal 必须和 ``SUBAGENT_ACTION_*`` 常量一一对应。

两边分开维护，新增 action 时容易只改一边：只加常量，模型看不到这个取值；只加 Literal，分发时没有对应分支。
"""

from __future__ import annotations

from typing import get_args

from app.tools import delegate_constants
from app.tools.delegate_contracts import _SubagentInput

_ACTION_PREFIX = "SUBAGENT_ACTION_"


def _constant_actions() -> set[str]:
    return {
        value
        for name, value in vars(delegate_constants).items()
        if name.startswith(_ACTION_PREFIX) and isinstance(value, str)
    }


def test_schema_actions_match_constants() -> None:
    schema = set(get_args(_SubagentInput.model_fields["action"].annotation))
    constants = _constant_actions()
    assert schema == constants, (
        f"只在 schema 里：{sorted(schema - constants)}；只在常量里：{sorted(constants - schema)}"
    )


def test_save_report_is_exposed_to_model() -> None:
    """0.4.6 起有 save_report（010ea4389）；差分黄金文件里的 subagent_tool enum 也含它。"""
    assert delegate_constants.SUBAGENT_ACTION_SAVE_REPORT in get_args(_SubagentInput.model_fields["action"].annotation)
