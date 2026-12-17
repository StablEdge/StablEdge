"""函数式工具：``StructuredTool.from_function`` 与 ``@tool`` 装饰器（复刻 langchain_core 1.7）。

参数 schema 未显式给出时从函数签名推断，注解恰好是 ``RunnableConfig`` 的参数不进 schema、运行时注入；
没有 ``coroutine`` 的同步工具整个调用放进线程池。描述取值顺序：显式描述 → 函数 docstring → 参数模型 docstring。
本文件派生自 langchain_core（MIT License, Copyright (c) LangChain, Inc.）。
"""

from __future__ import annotations

import inspect
import textwrap
from collections.abc import Awaitable, Callable
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, SkipValidation

from .config import RunnableConfig
from .tool_args import create_schema_from_function, filter_schema_args, runnable_config_param
from .tools import BaseTool, run_in_executor

#: pydantic ``BaseModel`` 自身 docstring 的开头；参数模型没写 docstring 时继承到的就是它，不能当工具描述。
_BASEMODEL_DOC_MARK = "A base class for creating Pydantic models"


class StructuredTool(BaseTool):
    description: str = ""
    args_schema: Annotated[Any, SkipValidation()] = Field(..., description="The tool schema.")
    func: Callable[..., Any] | None = None
    coroutine: Callable[..., Awaitable[Any]] | None = None

    async def ainvoke(self, input: Any, config: RunnableConfig | None = None, **kwargs: Any) -> Any:  # noqa: A002
        if not self.coroutine:
            return await run_in_executor(self.invoke, input, config, **kwargs)
        return await super().ainvoke(input, config, **kwargs)

    def _run(self, *args: Any, config: RunnableConfig, **kwargs: Any) -> Any:
        if self.func:
            if config_param := runnable_config_param(self.func):
                kwargs[config_param] = config
            return self.func(*args, **kwargs)
        msg = "StructuredTool does not support sync invocation."
        raise NotImplementedError(msg)

    async def _arun(self, *args: Any, config: RunnableConfig, **kwargs: Any) -> Any:
        if self.coroutine:
            if config_param := runnable_config_param(self.coroutine):
                kwargs[config_param] = config
            return await self.coroutine(*args, **kwargs)
        return await super()._arun(*args, config=config, **kwargs)

    @classmethod
    def from_function(
        cls,
        func: Callable[..., Any] | None = None,
        coroutine: Callable[..., Awaitable[Any]] | None = None,
        name: str | None = None,
        description: str | None = None,
        return_direct: bool = False,
        args_schema: Any = None,
        infer_schema: bool = True,
        *,
        response_format: Literal["content", "content_and_artifact"] = "content",
        **kwargs: Any,
    ) -> StructuredTool:
        source = func if func is not None else coroutine
        if source is None:
            msg = "Function and/or coroutine must be provided"
            raise ValueError(msg)
        name = name or source.__name__
        if args_schema is None and infer_schema:
            args_schema = create_schema_from_function(name, source, filter_args=filter_schema_args(source))
        description_ = _resolve_description(description, source, args_schema)
        return cls(
            name=name,
            func=func,
            coroutine=coroutine,
            args_schema=args_schema,
            description=description_,
            return_direct=return_direct,
            response_format=response_format,
            **kwargs,
        )


def _resolve_description(description: str | None, source: Callable[..., Any], args_schema: Any) -> str:
    resolved = description if description is not None else (source.__doc__ or None)
    if resolved is None and args_schema:
        if isinstance(args_schema, type) and issubclass(args_schema, BaseModel):
            resolved = args_schema.__doc__
            if resolved and _BASEMODEL_DOC_MARK in resolved:
                resolved = ""
            elif not resolved:
                resolved = None
        elif isinstance(args_schema, dict):
            resolved = args_schema.get("description")
        else:
            msg = f"Invalid args_schema: expected BaseModel or dict, got {args_schema}"
            raise TypeError(msg)
    if resolved is None:
        msg = "Function must have a docstring if description not provided."
        raise ValueError(msg)
    if description is None:
        resolved = textwrap.dedent(resolved).strip()
    return resolved.strip()


def tool(
    name_or_callable: str | Callable[..., Any] | None = None,
    *args: Any,
    description: str | None = None,
    return_direct: bool = False,
    args_schema: Any = None,
    infer_schema: bool = True,
    response_format: Literal["content", "content_and_artifact"] = "content",
    extras: dict[str, Any] | None = None,
) -> Any:
    """``@tool`` / ``@tool("名字")`` / ``tool(函数)`` / ``@tool(description=..., args_schema=...)``。"""
    if args:
        msg = "Too many arguments for tool decorator. A decorator "
        raise ValueError(msg)
    if not infer_schema and args_schema is None:
        msg = "tool(infer_schema=False) without args_schema is not supported."
        raise NotImplementedError(msg)

    def factory(tool_name: str) -> Callable[[Callable[..., Any]], BaseTool]:
        def build(dec_func: Callable[..., Any]) -> BaseTool:
            is_async = inspect.iscoroutinefunction(dec_func)
            return StructuredTool.from_function(
                None if is_async else dec_func,
                dec_func if is_async else None,
                name=tool_name,
                description=description,
                return_direct=return_direct,
                args_schema=args_schema,
                infer_schema=infer_schema,
                response_format=response_format,
                extras=extras,
            )

        return build

    if name_or_callable is None:
        return lambda func: factory(func.__name__)(func)
    if callable(name_or_callable) and hasattr(name_or_callable, "__name__"):
        return factory(name_or_callable.__name__)(name_or_callable)
    if isinstance(name_or_callable, str):
        return factory(name_or_callable)
    msg = (
        "The first argument must be a string or a callable with a __name__ for tool decorator. "
        f"Got {type(name_or_callable)}"
    )
    raise ValueError(msg)
