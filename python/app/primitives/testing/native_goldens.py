"""自研原语对黄金样本的比对辅助：读黄金文件、按名字构造自研消息、算与录制时同一套可比形状。

形状定义与当初的录制端（langchain_core 1.7，脚本已随删包删除）逐条对应，只是消息类换成 ``app.primitives._native``：

- 消息：``{"type", "data": model_dump()}``（``se.msg/1``）；
- 异常：``{"error": 类名, "message": 完整文本}``；
- 其它返回值：消息包成 ``{"message": ...}``，pydantic 对象记模型名 + 数据，不认识的对象记类型名。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from functools import cache
from pathlib import Path
from typing import Any, Final

from pydantic import BaseModel

from app.primitives._native import messages as native_messages
from app.primitives._native.config import RunnableConfig
from app.primitives._native.structured_tool import StructuredTool, tool
from app.primitives._native.tool_schema import convert_to_tool_schema
from app.primitives._native.tools import BaseTool, ToolException

from .golden_tools import ToolKit
from .tool_fingerprint import tool_fingerprint

TESTDATA_DIR: Final = Path(__file__).resolve().parents[1] / "testdata"
MSG_MARK: Final = "__msg__"
TUPLE_MARK: Final = "__tuple__"
EXPECT: Final = "expect"
#: 黄金文件里出现的消息类名；比对时映射到同名自研类。
MESSAGE_CLASS_NAMES: Final = frozenset(
    {
        "HumanMessage",
        "AIMessage",
        "SystemMessage",
        "ToolMessage",
        "RemoveMessage",
        "ChatMessage",
        "FunctionMessage",
        "AIMessageChunk",
        "HumanMessageChunk",
        "SystemMessageChunk",
        "ToolMessageChunk",
        "ChatMessageChunk",
        "FunctionMessageChunk",
    }
)


@cache
def load_golden(name: str) -> dict[str, Any]:
    return json.loads((TESTDATA_DIR / f"{name}.json").read_text(encoding="utf-8"))


def case_ids(cases: list[dict[str, Any]]) -> list[str]:
    return [str(case["name"]) for case in cases]


def native_kit() -> ToolKit:
    return ToolKit(
        tool=tool,
        structured_tool=StructuredTool,
        base_tool=BaseTool,
        runnable_config=RunnableConfig,
        tool_exception=ToolException,
    )


def message_class(name: str) -> type[Any]:
    if name not in MESSAGE_CLASS_NAMES:
        raise KeyError(name)
    return getattr(native_messages, name)


def build_message(spec: Mapping[str, Any]) -> Any:
    return message_class(spec["cls"])(**spec["kwargs"])


def decode_case_value(value: Any) -> Any:
    if isinstance(value, Mapping):
        if MSG_MARK in value:
            return build_message(value[MSG_MARK])
        if TUPLE_MARK in value:
            return tuple(decode_case_value(item) for item in value[TUPLE_MARK])
        return {key: decode_case_value(item) for key, item in value.items()}
    if isinstance(value, list):
        return [decode_case_value(item) for item in value]
    return value


def encode(message: Any) -> dict[str, Any]:
    return {"type": message.type, "data": message.model_dump()}


def error_record(exc: BaseException) -> dict[str, Any]:
    return {"error": type(exc).__name__, "message": str(exc)}


def jsonable(value: Any) -> Any:
    if isinstance(value, native_messages.BaseMessage):
        return {"message": encode(value)}
    if isinstance(value, BaseModel):
        return {"model": type(value).__name__, "data": value.model_dump(mode="json")}
    if isinstance(value, Mapping):
        return {str(key): jsonable(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [jsonable(item) for item in value]
    if value is None or isinstance(value, str | int | float | bool):
        return value
    return {"repr_type": type(value).__name__}


def tool_record(item: Any) -> dict[str, Any]:
    try:
        schema: Any = convert_to_tool_schema(item)
    except Exception as exc:  # noqa: BLE001 — 比的就是异常
        schema = error_record(exc)
    return {"name": item.name, "class": type(item).__name__, "fingerprint": tool_fingerprint(item), "schema": schema}


def roundtrip(value: Any) -> Any:
    """过一遍 JSON，让元组变列表、键变字符串，与黄金文件里的形状一致。"""
    return json.loads(json.dumps(value, ensure_ascii=False))
