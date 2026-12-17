"""差分场景用的假工具：行为确定，不碰宿主。工具 schema 会进 wire 请求体，录制与回放看到的是同一份。"""

from __future__ import annotations

import asyncio
from typing import Annotated, Any, Final, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

ECHO_PREFIX: Final = "result of"
#: 只读桩的名字：要在 ``PARALLEL_SAFE_TOOLS`` 里（才会并发执行），又不能是 ``LEGACY_TOOL_IDENTITIES`` 里的旧名。
#: 批 1 前用的 read / grep 是旧名，执行前被改写成 text_file，桩一次没跑过（两种引擎都报未知工具，比出假的零差异，
#: s16 的阻塞工具因此收不到取消）。pdf_read 的必需参数正好是 path（``required_tool_args``）。
READER_TOOL: Final = "pdf_read"
CALC_TOOL: Final = "calculator"


class _WriteRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["read"]
    path: str


class _WriteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["create"]
    path: str
    content: str


#: 同生产 text_file 的入参形状：按 action 区分的顶层判别联合。只读角色 / 子代理会把它收窄到只读动作
#: （``restrict_tool_actions``），平铺参数的桩在那里报「没有顶层 action 判别联合」（批 1 的 s15 / s24）。
_WRITE_SCHEMA: Final = TypeAdapter(
    Annotated[_WriteRead | _WriteCreate, Field(discriminator="action")]
).json_schema()


def echo_tool(name: str) -> Any:
    """按参数回显的只读工具（名字用 ``READER_TOOL`` / ``CALC_TOOL``，见上）。"""
    from app.primitives.tools import StructuredTool

    async def _run(path: str) -> str:
        return f"{ECHO_PREFIX} {name} {path}"

    return StructuredTool.from_function(coroutine=_run, name=name, description=f"{name}：按路径返回固定文本（测试桩）")


def blocking_tool(name: str, started: asyncio.Event, finished: list[str]) -> Any:
    """开始执行就 set *started*，然后一直挂着（等取消）；``finally`` 里记一笔，场景据此断言取消已传到工具。"""
    from app.primitives.tools import StructuredTool

    async def _run(path: str) -> str:
        started.set()
        try:
            await asyncio.Event().wait()
            return path
        finally:
            finished.append(name)

    return StructuredTool.from_function(coroutine=_run, name=name, description=f"{name}：长时间运行（测试桩）")


def write_tool(name: str) -> Any:
    """写文件形状的工具（``_WRITE_SCHEMA``）；取名 ``text_file`` 且 action=create 时会弹安全确认卡。"""
    from app.primitives.tools import StructuredTool

    async def _run(action: str, path: str, content: str = "") -> str:
        return f"{ECHO_PREFIX} {name} {action} {path} ({len(content)} chars)"

    return StructuredTool.from_function(
        coroutine=_run,
        name=name,
        description=f"{name}：写文件（测试桩，不落盘）",
        args_schema=_WRITE_SCHEMA,
    )


def failing_tool(name: str, message: str) -> Any:
    """一执行就抛异常（变成 error ToolMessage 的路径）。"""
    from app.primitives.tools import StructuredTool

    async def _run(path: str) -> str:
        raise RuntimeError(f"{message}: {path}")

    return StructuredTool.from_function(coroutine=_run, name=name, description=f"{name}：总是失败（测试桩）")
