"""黄金样本用的合成工具：当初用 langchain_core 1.7 的类录制（录制脚本已随删包删除），现在用自研类比对。

覆盖生产代码里实际出现的写法（统计见阶段3 对齐稿 §2）：

- ``@tool`` / ``@tool("name")`` 装饰异步与同步函数（同步函数在线程池里跑）；
- ``StructuredTool.from_function(coroutine=..., args_schema=...)``，函数用 ``**kwargs`` 收参数（``issue_tool`` 的写法）；
- ``BaseTool`` 子类：``args_schema`` 是 pydantic 模型，或是 JSON schema dict（``McpTool`` 的写法）；
- 注解**恰好是** ``RunnableConfig`` 的参数（名字任意）由运行时注入 config，且不进参数 schema；
- 工具里改 ContextVar 不外泄到调用方。

本文件刻意不写 ``from __future__ import annotations``：注解必须在定义时求值，``RunnableConfig`` 才能按对象识别。
"""

import json
import threading
from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, Field

#: 调用方设成 ``outer``；工具内部读它看上下文是否带进去，改它看是否外泄。
PROBE: ContextVar[str] = ContextVar("golden_probe", default="unset")
PROBE_OUTER = "outer"

DICT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "server": {"type": "string", "description": "服务器名"},
        "arguments": {"type": "object", "description": "原样透传的参数"},
    },
    "required": ["server"],
}


@dataclass(frozen=True)
class ToolKit:
    """一套工具实现（比对时传 ``app.primitives._native``）。"""

    tool: Callable[..., Any]
    structured_tool: Any
    base_tool: Any
    runnable_config: Any
    tool_exception: type[Exception]


class SearchInput(BaseModel):
    query: str = Field(description="检索词")
    limit: int = Field(default=5, ge=1, le=50, description="最多返回几条")
    mode: Literal["fast", "deep"] = "fast"


class ActionInput(BaseModel):
    action: Literal["read", "write"] = Field(description="动作")
    path: str | None = Field(default=None, description="路径；read 时必填")
    options: dict[str, Any] = Field(default_factory=dict, description="附加选项")


def _config_view(config: Any) -> dict[str, Any]:
    if not isinstance(config, dict):
        return {"type": type(config).__name__}
    return {
        "keys": sorted(config),
        "metadata": dict(config.get("metadata") or {}),
        "configurable": dict(config.get("configurable") or {}),
    }


def build_tools(kit: ToolKit) -> dict[str, Any]:  # noqa: C901 — 一个函数里集中定义全部合成工具，便于两边对照
    RunnableConfig = kit.runnable_config  # noqa: N806 — 注解里要用这个名字

    @kit.tool
    async def echo(text: str, count: int = 1) -> str:
        """把 text 重复 count 次。

        Args:
            text: 要重复的文本
            count: 次数
        """
        return text * count

    @kit.tool("config_probe")
    async def config_probe(key: str, run_config: RunnableConfig) -> dict:
        """读取调用方传入的 config（参数名不叫 config 也要注入）。"""
        return {"key": key, "config": _config_view(run_config)}

    @kit.tool
    def sync_tags(name: str, tags: list[str] | None = None) -> dict:
        """同步工具：返回入参、调用方的上下文值、是否在主线程。"""
        return {
            "name": name,
            "tags": tags,
            "probe": PROBE.get(),
            "main_thread": threading.current_thread() is threading.main_thread(),
        }

    @kit.tool
    async def set_probe(value: str) -> str:
        """在工具里改上下文变量，调用方不应看到。"""
        PROBE.set(value)
        return PROBE.get()

    @kit.tool
    async def fail_value(x: int) -> str:
        """抛普通异常。"""
        raise ValueError(f"坏参数 x={x}")

    @kit.tool
    async def fail_tool_exception(x: int) -> str:
        """抛 ToolException。"""
        raise kit.tool_exception(f"工具失败 x={x}")

    async def _search(query: str, limit: int = 5, mode: str = "fast") -> list:
        return [query, limit, mode]

    struct_search = kit.structured_tool.from_function(
        coroutine=_search,
        name="struct_search",
        description="按词检索，返回列表。",
        args_schema=SearchInput,
    )

    async def _kwargs_run(run_config: RunnableConfig = None, **fields: Any) -> str:  # type: ignore[assignment]
        payload = {"fields": fields, "config": _config_view(run_config)}
        return json.dumps(payload, ensure_ascii=False, sort_keys=True)

    struct_kwargs = kit.structured_tool.from_function(
        coroutine=_kwargs_run,
        name="struct_kwargs",
        description="用 **kwargs 收参数的结构化工具。",
        args_schema=ActionInput,
    )

    async def _inferred(a: int, b: str = "x", flags: list[int] | None = None) -> str:
        """推断 schema 的结构化工具。"""
        return f"{a}|{b}|{flags}"

    struct_inferred = kit.structured_tool.from_function(coroutine=_inferred, name="struct_inferred")

    class ActionTool(kit.base_tool):
        name: str = "action_tool"
        description: str = "按动作操作（BaseTool 子类，pydantic 参数模型）。"
        args_schema: type[BaseModel] = ActionInput

        def _run(self, *args: Any, **kwargs: Any) -> str:
            raise NotImplementedError("async only")

        async def _arun(
            self,
            action: str,
            path: str | None = None,
            options: dict[str, Any] | None = None,
            run_config: RunnableConfig = None,  # type: ignore[assignment]
        ) -> str:
            payload = {"action": action, "path": path, "options": options, "config": _config_view(run_config)}
            return json.dumps(payload, ensure_ascii=False, sort_keys=True)

    class DictSchemaTool(kit.base_tool):
        name: str = "dict_schema_tool"
        description: str = "参数 schema 是 dict，原样透传。"
        args_schema: Any = DICT_SCHEMA

        def _run(self, *args: Any, **kwargs: Any) -> str:
            raise NotImplementedError("async only")

        async def _arun(self, *args: Any, **kwargs: Any) -> str:
            return json.dumps({"args": list(args), "kwargs": kwargs}, ensure_ascii=False, sort_keys=True)

    tools = [
        echo,
        config_probe,
        sync_tags,
        set_probe,
        fail_value,
        fail_tool_exception,
        struct_search,
        struct_kwargs,
        struct_inferred,
        ActionTool(),
        DictSchemaTool(),
    ]
    return {tool.name: tool for tool in tools}
