"""工具参数错误的识别与回执文案。

参数错误是确定性的：同一组参数原样重试只会得到同一个错误。回执因此要说清
错在哪个参数、该怎么改，而不是回显 pydantic 的原始报错；执行层再据
``TOOL_ARGUMENTS_INVALID`` 拦下本轮内原样重复的调用（见 ``repeat_failure_guard``）。

参数为空或缺必需字段另记 ``TOOL_ARGUMENTS_EMPTY``：这通常不是模型写错了哪个值，而是输出被截断或模型在
反复吐空参数。提示从同一工具第 2 次起升级为「别再调用它，用文字说明」，同一轮连续
``EMPTY_ARGS_MAX_CONSECUTIVE`` 次就停止本轮（见 ``app.agent.services.empty_args_guard``）。

放在工具层：工具自己（如 ``text_file_args``）要抛 ``ToolArgumentError``，不该为此依赖 agent 层；
``app.agent.tool_errors`` 原样转出，执行层沿用旧路径。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from pydantic import BaseModel, ValidationError

from app.llm.proxy.required_tool_args import TOOL_REQUIRED_ARG_FIELDS

TOOL_ARGUMENTS_INVALID = "TOOL_ARGUMENTS_INVALID"
#: 参数为空或缺工具 schema 的必需字段（工具未执行）。
TOOL_ARGUMENTS_EMPTY = "TOOL_ARGUMENTS_EMPTY"
#: 同一轮内同一工具连续这么多次参数为空或不完整，就停止本轮。
EMPTY_ARGS_MAX_CONSECUTIVE = 3
#: 同一工具第几次起提示升级为「别再调用，改用文字说明」。
EMPTY_ARGS_ESCALATE_FROM = 2
ARGUMENT_ERROR_PREFIX = "参数无效："
ARGUMENT_ERROR_SUFFIX = "请按工具参数定义改正后再调用；原样重试会得到同样的错误。"
ARGUMENT_ERROR_MAX_ITEMS = 5

#: 登记了必需字段的工具（真源 ``required_tool_args``）；未登记的工具由执行层按其 schema 判定。
TOOLS_REQUIRING_ARGS = frozenset(TOOL_REQUIRED_ARG_FIELDS)

_VALUE_ERROR_PREFIX = "Value error, "
# pydantic v2 ``ErrorDetails.type`` 的取值（https://docs.pydantic.dev/latest/errors/validation_errors/）。
_PYDANTIC_MISSING = "missing"
_PYDANTIC_EXTRA_FORBIDDEN = "extra_forbidden"
_PYDANTIC_UNION_TAG_NOT_FOUND = "union_tag_not_found"
_PYDANTIC_UNION_TAG_INVALID = "union_tag_invalid"


class ToolArgumentError(ValueError):
    """工具自行判定的参数错误；消息直接写给模型看。"""


def is_argument_error(error: object, tool: object = None, tool_input: object = None) -> bool:
    """只有入参校验失败才算参数错误：工具主动抛的 ``ToolArgumentError``，或入参过不了工具的调用 schema。

    工具内部校验 Host 响应、确认凭据等抛出的 ``ValidationError`` 与入参无关，换个时机重试可能成功。
    """
    if isinstance(error, ToolArgumentError):
        return True
    return isinstance(error, ValidationError) and _schema_rejects(tool, tool_input)


def _schema_rejects(tool: object, tool_input: object) -> bool:
    """LangChain 执行前用 ``tool_call_schema`` 校验入参（不含注入参数）；重做一遍判断报错是否出在这里。"""
    schema = getattr(tool, "tool_call_schema", None)
    if not (isinstance(schema, type) and issubclass(schema, BaseModel)) or not isinstance(tool_input, dict):
        return False
    try:
        schema.model_validate(tool_input)
    except ValidationError:
        return True
    return False


def validation_details(
    error: ValidationError,
    supported_fields: Mapping[str, Sequence[str]] | None = None,
) -> str:
    """pydantic 报错写成一句不回显入参的说明。

    ``supported_fields`` 是判别联合工具各 action 接受的参数；给了就在「不支持参数」之后
    列出该 action 支持的参数，模型不必再猜。
    """
    items = error.errors(include_url=False, include_input=False)
    parts = [_describe_item(item) for item in items[:ARGUMENT_ERROR_MAX_ITEMS]]
    parts.extend(_supported_hints(items, supported_fields or {}))
    return "；".join(parts) + "。"


def _supported_hints(items: list[Any], supported_fields: Mapping[str, Sequence[str]]) -> list[str]:
    actions: list[str] = []
    for item in items:
        loc = item.get("loc") or ()
        action = str(loc[0]) if loc else ""
        if item.get("type") == _PYDANTIC_EXTRA_FORBIDDEN and action in supported_fields and action not in actions:
            actions.append(action)
    return [f"{action} 支持：{', '.join(supported_fields[action])}" for action in actions]


def empty_arguments_message(tool_name: str, attempt: int = 1, missing: Sequence[str] = ()) -> str:
    """参数为空或缺必需字段时回给模型的话。

    *attempt* 是同一轮内该工具连续第几次这样：第 1 次让模型补全参数重试；从
    ``EMPTY_ARGS_ESCALATE_FROM`` 次起要求它停止调用该工具、改用文字说明；到
    ``EMPTY_ARGS_MAX_CONSECUTIVE`` 次告诉它本轮已停止。
    """
    lacking = f"（缺少 {', '.join(missing)}）" if missing else ""
    if attempt >= EMPTY_ARGS_MAX_CONSECUTIVE:
        return (
            f"Error: {tool_name} 已连续 {attempt} 次收到空参数或不完整参数{lacking}，没有执行，本轮已停止。"
            "请等待用户重试或换模型。"
        )
    if attempt >= EMPTY_ARGS_ESCALATE_FROM:
        return (
            f"Error: {tool_name} 已连续 {attempt} 次收到空参数或不完整参数{lacking}，没有执行。"
            f"不要再调用 {tool_name}：请直接用文字说明你原本打算做什么、卡在哪里，或向用户提问。"
            f"同一轮内连续 {EMPTY_ARGS_MAX_CONSECUTIVE} 次将自动停止本轮。"
        )
    return (
        f"Error: {tool_name} 需要参数但收到空参数或不完整参数{lacking}，没有执行。"
        "可能是模型输出被截断导致；请按工具参数定义平铺传入完整参数后重试，内容过长时分步写。"
    )


def _describe_item(item: Any) -> str:
    field = ".".join(str(part) for part in item.get("loc") or ())
    kind = str(item.get("type") or "")
    ctx = item.get("ctx") or {}
    if kind == _PYDANTIC_MISSING:
        return f"缺少参数 {field}"
    if kind == _PYDANTIC_EXTRA_FORBIDDEN:
        return f"不支持参数 {field}"
    if kind == _PYDANTIC_UNION_TAG_NOT_FOUND:
        return f"缺少参数 {ctx.get('discriminator', '')}".replace("'", "")
    if kind == _PYDANTIC_UNION_TAG_INVALID:
        discriminator = str(ctx.get("discriminator", "")).replace("'", "")
        expected = str(ctx.get("expected_tags", "")).replace("'", "")
        return f"{discriminator}={ctx.get('tag', '')} 无效，可选 {expected}"
    message = str(item.get("msg") or "").removeprefix(_VALUE_ERROR_PREFIX)
    return f"{field}：{message}" if field else message


def describe_tool_error(error: object) -> str:
    """参数错误转成一句可操作的说明；其余错误保持原文。"""
    if isinstance(error, ValidationError):
        return f"{ARGUMENT_ERROR_PREFIX}{validation_details(error)}{ARGUMENT_ERROR_SUFFIX}"
    if isinstance(error, ToolArgumentError):
        return f"{ARGUMENT_ERROR_PREFIX}{error}{ARGUMENT_ERROR_SUFFIX}"
    return str(error)
