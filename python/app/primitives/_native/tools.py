"""工具基类（复刻 langchain_core 1.7 ``BaseTool`` 的调用语义，不含回调与追踪）。

调用链：``ainvoke`` → 补全 config、拆 tool_call → ``arun`` → ``_parse_input`` 校验参数 → 在复制的 context 里
（设好环境 config）跑 ``_arun``，注解恰好是 ``RunnableConfig`` 的参数注入 config → 带 tool_call_id 时包成 ToolMessage。
同步工具在线程池里跑；工具里改的 ContextVar 不外泄。由黄金样本 ``tool_invoke.json`` 锁定。
本文件的调用语义派生自 langchain_core（MIT License, Copyright (c) LangChain, Inc.）。
"""

from __future__ import annotations

import asyncio
import inspect
import json
from collections.abc import Callable, Mapping, Sequence
from contextvars import copy_context
from functools import partial
from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, SkipValidation, ValidationError

from .config import RunnableConfig, child_config, config_context, ensure_config
from .constants import (
    STATUS_ERROR,
    STATUS_SUCCESS,
    TOOL_CALL_TYPE,
    TOOL_MESSAGE_BLOCK_TYPES,
    VAR_ARGS_FIELD,
    VAR_KWARGS_FIELD,
)
from .messages import ToolMessage, ToolOutputMixin
from .tool_args import create_schema_from_function, create_subset_model, patch_json_schema_cache, runnable_config_param

_TOOL_CALL_SCHEMA_FIELDS = frozenset({"args_schema", "description", "name"})
_CONTENT_AND_ARTIFACT = "content_and_artifact"
_RUN_MANAGER_PARAM = "run_manager"
_DEFAULT_TOOL_ERROR = "Tool execution error"
_DEFAULT_VALIDATION_ERROR = "Tool input validation error"


class ToolException(Exception):  # noqa: N818 — 名字沿用，调用方按它捕获
    """工具主动报告的失败；``handle_tool_error`` 打开时转成错误结果而不抛出。"""


def is_tool_call(value: Any) -> bool:
    return isinstance(value, dict) and value.get("type") == TOOL_CALL_TYPE


def prep_run_args(value: Any, config: RunnableConfig | None, **kwargs: Any) -> tuple[Any, dict[str, Any]]:
    config = ensure_config(config)
    if is_tool_call(value):
        tool_call_id: str | None = value["id"]
        tool_input = value["args"].copy()
    else:
        tool_call_id, tool_input = None, value
    run_kwargs = {
        "callbacks": config.get("callbacks"),
        "tags": config.get("tags"),
        "metadata": config.get("metadata"),
        "run_name": config.get("run_name"),
        "run_id": config.pop("run_id", None),
        "config": config,
        "tool_call_id": tool_call_id,
    }
    return tool_input, {**run_kwargs, **kwargs}


def _is_content_block(obj: Any) -> bool:
    return isinstance(obj, str) or (isinstance(obj, dict) and obj.get("type") in TOOL_MESSAGE_BLOCK_TYPES)


def _stringify(content: Any) -> str:
    try:
        return json.dumps(content, ensure_ascii=False)
    except Exception:  # noqa: BLE001 — 序列化不了就退回 str()
        return str(content)


def format_output(content: Any, artifact: Any, tool_call_id: str | None, name: str, status: str) -> Any:
    if isinstance(content, list) and content and all(isinstance(item, ToolOutputMixin) for item in content):
        return content
    if isinstance(content, ToolOutputMixin) or tool_call_id is None:
        return content
    if isinstance(content, str):
        normalized: Any = content
    elif isinstance(content, Sequence) and all(_is_content_block(e) for e in content):
        normalized = list(content)
    else:
        normalized = _stringify(content)
    return ToolMessage(normalized, artifact=artifact, tool_call_id=tool_call_id, name=name, status=status)


def _handled(flag: Any, error: Exception, default: str) -> Any:
    """``True``：工具错误用异常文本（没有就用默认文本），校验错误一律用默认文本；字符串原样；可调用对象算出来。"""
    if isinstance(flag, bool):
        if isinstance(error, ToolException) and error.args:
            return error.args[0]
        return default
    if isinstance(flag, str):
        return flag
    if callable(flag):
        return flag(error)
    msg = f"Got unexpected type of error handler flag. Expected bool, str or callable. Received: {flag}"
    raise ValueError(msg)


async def run_in_executor(func: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    """在默认线程池里跑同步函数，带上当前 context 的副本。"""

    def wrapper() -> Any:
        try:
            return func(*args, **kwargs)
        except StopIteration as exc:
            raise RuntimeError from exc

    return await asyncio.get_running_loop().run_in_executor(None, partial(copy_context().run, wrapper))


class BaseTool(BaseModel):
    name: str
    description: str
    args_schema: Annotated[Any, SkipValidation()] = Field(default=None, description="The tool schema.")
    return_direct: bool = False
    verbose: bool = False
    callbacks: Any = Field(default=None, exclude=True)
    tags: list[str] | None = None
    metadata: dict[str, Any] | None = None
    handle_tool_error: Any = False
    handle_validation_error: Any = False
    response_format: Literal["content", "content_and_artifact"] = "content"
    extras: dict[str, Any] | None = None

    model_config = ConfigDict(arbitrary_types_allowed=True, protected_namespaces=())

    _tool_call_schema_memo: Any = PrivateAttr(default=None)

    def __init__(self, **kwargs: Any) -> None:
        schema = kwargs.get("args_schema")
        if schema is not None and not _is_model_class(schema) and not isinstance(schema, dict):
            msg = f"args_schema must be a subclass of pydantic BaseModel or a JSON schema dict. Got: {schema}."
            raise TypeError(msg)
        super().__init__(**kwargs)

    def __setattr__(self, name: str, value: Any) -> None:
        super().__setattr__(name, value)
        if name in _TOOL_CALL_SCHEMA_FIELDS and self.__pydantic_private__ is not None:
            self._tool_call_schema_memo = None

    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Self:
        copied = super().model_copy(update=update, deep=deep)
        if update and not _TOOL_CALL_SCHEMA_FIELDS.isdisjoint(update):
            copied._tool_call_schema_memo = None
        return copied

    def get_name(self) -> str:
        return self.name

    @property
    def is_single_input(self) -> bool:
        return len({k for k in self.args if k != VAR_KWARGS_FIELD}) == 1

    @property
    def args(self) -> dict[str, Any]:
        if isinstance(self.args_schema, dict):
            return self.args_schema["properties"]
        schema = self.tool_call_schema
        return (schema if isinstance(schema, dict) else schema.model_json_schema())["properties"]

    def get_input_schema(self, config: RunnableConfig | None = None) -> Any:
        if self.args_schema is not None:
            return self.args_schema
        return create_schema_from_function(self.name, self._run)

    @property
    def tool_call_schema(self) -> Any:
        """发给模型的参数 schema：dict schema 附上描述；模型 schema 按工具名重建（结果缓存）。"""
        if isinstance(self.args_schema, dict):
            return {**self.args_schema, "description": self.description} if self.description else self.args_schema
        if (memo := self._tool_call_schema_memo) is not None:
            return memo
        full_schema = self.get_input_schema()
        if not full_schema.__pydantic_complete__:
            full_schema.model_rebuild()
        fields = _signature_fields(full_schema)
        subset = create_subset_model(self.name, full_schema, fields, fn_description=self.description)
        patch_json_schema_cache(subset)
        self._tool_call_schema_memo = subset
        return subset

    def _run(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    async def _arun(self, *args: Any, **kwargs: Any) -> Any:
        kwargs.pop(_RUN_MANAGER_PARAM, None)
        return await run_in_executor(self._run, *args, **kwargs)

    def _parse_input(self, tool_input: str | dict[str, Any], tool_call_id: str | None) -> str | dict[str, Any]:
        input_args = self.args_schema
        if isinstance(tool_input, str):
            if input_args is not None:
                if isinstance(input_args, dict):
                    msg = "String tool inputs are not allowed when using tools with JSON schema args_schema."
                    raise ValueError(msg)
                input_args.model_validate({next(iter(input_args.model_fields)): tool_input})
            return tool_input
        if input_args is None or isinstance(input_args, dict):
            return tool_input
        if not _is_model_class(input_args):
            msg = f"args_schema must be a Pydantic BaseModel, got {self.args_schema}"
            raise NotImplementedError(msg)
        result = input_args.model_validate(tool_input)
        fields = input_args.model_fields
        validated: dict[str, Any] = {}
        for k in result.model_dump():
            if k in tool_input or k in result.model_fields_set:
                validated[k] = getattr(result, k)
            elif k in fields and k not in {VAR_ARGS_FIELD, VAR_KWARGS_FIELD} and not fields[k].is_required():
                validated[k] = getattr(result, k)
        return validated

    def _to_args_and_kwargs(self, tool_input: Any, tool_call_id: str | None) -> tuple[tuple[Any, ...], dict[str, Any]]:
        if _is_model_class(self.args_schema) and not self.args_schema.model_fields:
            return (), {}
        parsed = self._parse_input(tool_input, tool_call_id)
        if isinstance(parsed, str):
            return (parsed,), {}
        if isinstance(parsed, dict):
            return (), parsed.copy()
        msg = f"Invalid tool input type: {type(parsed)}"
        raise TypeError(msg)

    def invoke(self, input: Any, config: RunnableConfig | None = None, **kwargs: Any) -> Any:  # noqa: A002
        tool_input, run_kwargs = prep_run_args(input, config, **kwargs)
        return self.run(tool_input, **run_kwargs)

    async def ainvoke(self, input: Any, config: RunnableConfig | None = None, **kwargs: Any) -> Any:  # noqa: A002
        tool_input, run_kwargs = prep_run_args(input, config, **kwargs)
        return await self.arun(tool_input, **run_kwargs)

    def run(
        self, tool_input: Any, *, config: RunnableConfig | None = None, tool_call_id: str | None = None, **_: Any
    ) -> Any:
        try:
            tool_args, tool_kwargs = self._to_args_and_kwargs(tool_input, tool_call_id)
            with config_context(child_config(ensure_config(config))) as ctx:
                if config_param := runnable_config_param(self._run):
                    tool_kwargs[config_param] = config
                response = ctx.run(self._run, *tool_args, **tool_kwargs)
        except (ValidationError, ToolException) as exc:
            return self._handled_error(exc, tool_call_id)
        return self._finish(response, tool_call_id)

    async def arun(
        self, tool_input: Any, *, config: RunnableConfig | None = None, tool_call_id: str | None = None, **_: Any
    ) -> Any:
        try:
            tool_args, tool_kwargs = self._to_args_and_kwargs(tool_input, tool_call_id)
            with config_context(child_config(ensure_config(config))) as ctx:
                target = self._run if type(self)._arun is BaseTool._arun else self._arun
                if config_param := runnable_config_param(target):
                    tool_kwargs[config_param] = config
                response = await asyncio.create_task(self._arun(*tool_args, **tool_kwargs), context=ctx)
        except (ValidationError, ToolException) as exc:
            return self._handled_error(exc, tool_call_id)
        return self._finish(response, tool_call_id)

    def _handled_error(self, exc: ValidationError | ToolException, tool_call_id: str | None) -> Any:
        is_validation = isinstance(exc, ValidationError)
        flag = self.handle_validation_error if is_validation else self.handle_tool_error
        if not flag:
            raise exc
        default = _DEFAULT_VALIDATION_ERROR if is_validation else _DEFAULT_TOOL_ERROR
        return format_output(_handled(flag, exc, default), None, tool_call_id, self.name, STATUS_ERROR)

    def _finish(self, response: Any, tool_call_id: str | None) -> Any:
        content, artifact = response, None
        if self.response_format == _CONTENT_AND_ARTIFACT:
            msg = (
                "Since response_format='content_and_artifact' a two-tuple of the message content and raw tool output "
                f"is expected. Instead, generated response is of type: {type(response)}."
            )
            if not isinstance(response, tuple):
                raise ValueError(msg)
            try:
                content, artifact = response
            except ValueError:
                raise ValueError(msg) from None
        return format_output(content, artifact, tool_call_id, self.name, STATUS_SUCCESS)


def _is_model_class(value: Any) -> bool:
    return isinstance(value, type) and issubclass(value, BaseModel)


def _signature_fields(model: type[BaseModel]) -> list[str]:
    """按模型构造签名的顺序列字段（签名里用别名的映射回字段名），与 LC 取 tool_call_schema 字段的方式一致。"""
    fields = model.model_fields
    alias_map = {field.alias: name for name, field in fields.items() if field.alias}
    names = [alias_map.get(p, p) for p in inspect.signature(model).parameters if p in fields or p in alias_map]
    return list(dict.fromkeys(names))
