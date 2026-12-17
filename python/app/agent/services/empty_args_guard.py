"""空参数 / 不完整参数的工具调用：执行层判定、提示升级与同一轮止损。

2026-11-13 Internal 现场：主模型 503 后切到兜底模型 glm-5.3-flashx，它在同一轮里连续 285 次
发出 ``terminal({})``，每次只收到一句「请重新尝试」，28 分钟没有停。这里补三件事：

- ``incomplete_tool_args``：执行前判定参数是否完整。必需字段从工具自己的 schema 推导，
  口径与流式守卫同一真源（``required_tool_args``）——所有工具都覆盖；
- ``escalate_empty_args``：同一轮内同一工具连续第 2 次起，回执改为「别再调用这个工具，
  用文字说明」；
- ``raise_if_empty_args_loop``：同一工具连续 ``EMPTY_ARGS_MAX_CONSECUTIVE`` 次后，agent 节点
  在下一次调模型前抛 ``EmptyToolArgsLoopError``，本轮以明确错误结束（error 帧带
  ``TOOL_ARGUMENTS_EMPTY_LOOP``）。在 agent 节点抛而不在工具节点抛：工具结果先落进状态，
  历史里每个 tool_call 都有对应结果。

「连续」按工具分别计：同一工具中间成功过一次就重新计数；别的工具的结果不打断它。
"""

from __future__ import annotations

import logging
from collections.abc import Iterable, Mapping
from functools import cache
from typing import Any

from pydantic import BaseModel

from app.agent.services.repeat_failure_guard import turn_tool_results
from app.agent.tool_errors import EMPTY_ARGS_MAX_CONSECUTIVE, TOOL_ARGUMENTS_EMPTY, empty_arguments_message
from app.llm.proxy.required_tool_args import (
    NO_REQUIREMENT,
    TOOL_REQUIRED_ARG_FIELDS,
    RequiredArgs,
    json_schema_required_args,
    missing_against,
)
from app.primitives.messages import ToolMessage
from app.primitives.tools import BaseTool

logger = logging.getLogger(__name__)

#: 本轮因空参数死循环被停止时 error 帧的 code。
TOOL_ARGUMENTS_EMPTY_LOOP = "TOOL_ARGUMENTS_EMPTY_LOOP"
#: 工具结果上记录缺了哪些字段（只给本模块升级提示用，不进模型可见内容）。
MISSING_FIELDS_KEY = "missing_fields"
EMPTY_ARGS_LOOP_MESSAGE = (
    "模型在这一轮里连续 {count} 次调用 {tool} 都没有给出完整参数（参数为空或缺少必需字段），"
    "已停止本轮以免空转。可以重试，或换一个模型再试。"
)


class EmptyToolArgsLoopError(RuntimeError):
    """同一轮内同一工具连续多次收到空参数或不完整参数；``code`` 由 error 帧原样带给前端。"""

    code = TOOL_ARGUMENTS_EMPTY_LOOP

    def __init__(self, tool_name: str, count: int) -> None:
        super().__init__(EMPTY_ARGS_LOOP_MESSAGE.format(count=count, tool=tool_name))
        self.tool_name = tool_name
        self.count = count


@cache
def _model_required(model: type[BaseModel]) -> RequiredArgs:
    try:
        return json_schema_required_args(model.model_json_schema())
    except Exception:  # 生成不了 schema 的工具按「无必需字段」处理，交给工具自己的校验
        logger.debug("cannot derive required fields from %s", model, exc_info=True)
        return NO_REQUIREMENT


def schema_required_args(tool: BaseTool) -> RequiredArgs:
    """工具调用 schema（不含注入参数）的必需字段，推导口径同流式守卫（``json_schema_required_args``）。"""
    schema = getattr(tool, "tool_call_schema", None)
    if isinstance(schema, type) and issubclass(schema, BaseModel):
        return _model_required(schema)
    return json_schema_required_args(schema)


def incomplete_tool_args(tool_name: str, tool_input: object, tool: BaseTool | None) -> tuple[str, ...]:
    """这次调用缺了哪些必需字段；空元组表示不算「不完整」。

    与流式守卫同一口径（``missing_against``）：参数为空时缺任何 schema 必需字段都算；给了参数时只看判别字段
    与兜底登记。给了参数只是少写普通字段的是普通参数错误，由工具 schema 校验报出具体字段
    （``TOOL_ARGUMENTS_INVALID``）。工具对象拿不到时只用兜底登记。
    """
    derived = schema_required_args(tool) if tool is not None else NO_REQUIREMENT
    return missing_against(tool_input, TOOL_REQUIRED_ARG_FIELDS.get(tool_name, ()), derived)


def _is_empty_args_result(result: Mapping[str, Any]) -> bool:
    return result.get("error_code") == TOOL_ARGUMENTS_EMPTY


def _advance(streaks: dict[str, int], result: Mapping[str, Any]) -> int:
    """按一条工具结果推进该工具的连续计数，返回推进后的值。"""
    name = str(result.get("tool_name") or "")
    streaks[name] = streaks.get(name, 0) + 1 if _is_empty_args_result(result) else 0
    return streaks[name]


def empty_args_streaks(results: Iterable[Mapping[str, Any]]) -> dict[str, int]:
    """各工具截至最后一条结果的连续空参数次数。"""
    streaks: dict[str, int] = {}
    for result in results:
        _advance(streaks, result)
    return streaks


def escalate_empty_args(
    executed: list[tuple[ToolMessage, dict[str, Any]]],
    previous_results: Iterable[Mapping[str, Any]],
) -> list[tuple[ToolMessage, dict[str, Any]]]:
    """按本轮连续次数改写这一批里空参数结果的回执：第 2 次起要求停用该工具、改用文字说明。

    *executed* 须已按模型发出的顺序排好；回执与 ToolMessage 同步改写，两边逐字一致。
    """
    streaks = empty_args_streaks(previous_results)
    rewritten: list[tuple[ToolMessage, dict[str, Any]]] = []
    for message, result in executed:
        attempt = _advance(streaks, result)
        if not _is_empty_args_result(result):
            rewritten.append((message, result))
            continue
        name = str(result.get("tool_name") or "")
        text = empty_arguments_message(name, attempt, result.get(MISSING_FIELDS_KEY) or ())
        rewritten.append((message.model_copy(update={"content": text}), {**result, "output": text}))
    return rewritten


def raise_if_empty_args_loop(state: Mapping[str, Any]) -> None:
    """本轮（``turn_tool_results``）某个工具已连续 ``EMPTY_ARGS_MAX_CONSECUTIVE`` 次空参数时抛 ``EmptyToolArgsLoopError``。"""
    for name, count in empty_args_streaks(turn_tool_results(state)).items():
        if count >= EMPTY_ARGS_MAX_CONSECUTIVE:
            logger.warning("Stopping turn: tool %s received empty/incomplete arguments %d times in a row", name, count)
            raise EmptyToolArgsLoopError(name, count)
