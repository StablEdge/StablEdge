"""模型把整组参数包进 ``{"input": "<JSON>"}`` 时展开成平铺参数。

这是常见的模型输出错误：参数原样重试只会再失败一次。展开放在工具调用归一处（``tool_node``），
守门、审批、项目规则预检、执行与回执看到的都是展开后的参数，不会因为外面多包一层而绕过判断。

``input`` 本身是合法参数名的工具（如 terminal 的 write）不能凭形状判断：只有调用 schema 能校验、
原参数过不了而展开后能过时才展开。terminal 的正常 write 一定带 ``action`` 与 ``shell_id``，
参数不会只有 ``input`` 一个键，所以不会被误拆。
"""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping
from typing import Any

from pydantic import BaseModel, ValidationError

from app.agent.skill_identity import needs_verbatim_skill_result
from app.primitives.tools import BaseTool
from app.tools.text_file_args import INPUT_WRAPPER_KEY

__all__ = [
    "ARGUMENTS_UNWRAPPED_KEY",
    "ARGUMENTS_UNWRAPPED_NOTICE",
    "unwrap_input_arguments",
    "with_unwrapped_notice",
]

#: 归一后的调用与工具运行 metadata 上都标记"参数是展开得来的"：ToolMessage 与事件流（落库、回放）
#: 各自据此加同一句提示，两边逐字一致。只加在成功的结果上；失败时参数报错本身已说明问题。
ARGUMENTS_UNWRAPPED_KEY = "arguments_unwrapped"
ARGUMENTS_UNWRAPPED_NOTICE = (
    "[参数已自动展开] 本次参数被整体包进了 input 字段，已按平铺参数执行；"
    '之后请直接平铺传参，不要写成 {"input": "..."}。'
)

_SCHEMA_PROPERTIES = "properties"


def _wrapped_payload(args: object) -> dict[str, Any] | None:
    """参数只有 ``input`` 一个键、且它是 JSON 对象（或其字符串）时返回里面的对象。"""
    if not isinstance(args, Mapping) or set(args) != {INPUT_WRAPPER_KEY}:
        return None
    value = args[INPUT_WRAPPER_KEY]
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return None
    if not isinstance(value, dict) or not value or set(value) == {INPUT_WRAPPER_KEY}:
        return None
    return value


def _pydantic_schema(tool: BaseTool) -> type[BaseModel] | None:
    schema = getattr(tool, "tool_call_schema", None)
    return schema if isinstance(schema, type) and issubclass(schema, BaseModel) else None


def _json_schema(tool: BaseTool) -> object:
    model = _pydantic_schema(tool)
    if model is not None:
        return model.model_json_schema()
    return getattr(tool, "tool_call_schema", None)


def _property_names(node: object) -> Iterator[str]:
    """schema 里出现过的全部属性名（含联合分支与嵌套对象）；宁多勿少，多了只会少展开。"""
    if isinstance(node, Mapping):
        properties = node.get(_SCHEMA_PROPERTIES)
        if isinstance(properties, Mapping):
            yield from (str(name) for name in properties)
        for value in node.values():
            yield from _property_names(value)
    elif isinstance(node, list):
        for item in node:
            yield from _property_names(item)


def _accepts(model: type[BaseModel], args: Mapping[str, Any]) -> bool:
    try:
        model.model_validate(dict(args))
    except ValidationError:
        return False
    return True


def _should_unwrap(tool: BaseTool, wrapped: Mapping[str, Any], payload: dict[str, Any]) -> bool:
    if INPUT_WRAPPER_KEY not in set(_property_names(_json_schema(tool))):
        return True
    model = _pydantic_schema(tool)
    return model is not None and not _accepts(model, wrapped) and _accepts(model, payload)


def with_unwrapped_notice(
    text: str, metadata: Mapping[str, Any] | None, tool_name: str = "", tool_args: object = None
) -> str:
    """参数是展开得来的时在工具输出前加提示；要原样透传的 Skill 结果（DAB 逐字校验，Q279）不加。"""
    if needs_verbatim_skill_result(tool_name, tool_args, text) or not (metadata or {}).get(ARGUMENTS_UNWRAPPED_KEY):
        return text
    return f"{ARGUMENTS_UNWRAPPED_NOTICE}\n{text}"


def unwrap_input_arguments(tool_call: Mapping[str, Any], tool_map: Mapping[str, BaseTool]) -> dict[str, Any]:
    """被包进 ``input`` 的参数展开成平铺参数并打标记；不满足条件时原样复制。"""
    call = dict(tool_call)
    payload = _wrapped_payload(call.get("args"))
    tool = tool_map.get(str(call.get("name") or ""))
    if payload is None or tool is None or not _should_unwrap(tool, call["args"], payload):
        return call
    call["args"] = payload
    call[ARGUMENTS_UNWRAPPED_KEY] = True
    return call
