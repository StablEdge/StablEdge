"""模型原样发出的工具调用（wire call）：执行前的归一改写不能影响下一轮回放。

``tool_node`` 在执行前把调用改写成真实工具与平铺参数（延迟调用解包、``input`` 包装展开、旧工具名
换成新协议），守门、审批、事件都只认改写后的调用；可轮内发给模型的历史里仍是模型原样发出的
那一份。``tool_start`` 帧只带改写后的 tool / input 时，没收到流式参数的前端（隐藏工具、插件、
不流式发参数的模型）只能落库改写后的调用，下一轮回放的 tool_calls 与轮内不同，缓存前缀断开。

所以归一时把原样调用挂在改写后的调用上，执行时写进工具 run 的 metadata，流层据此给
``tool_start`` 帧补 ``wire_name`` / ``wire_args``（见 ``docs/events.md``）。
"""

from __future__ import annotations

import copy
from collections.abc import Mapping
from typing import Any

from app.agent.services.repaired_arguments import ARGUMENTS_REPAIRED_FIELDS_KEY, repaired_fields
from app.agent.services.tool_protocol import normalize_legacy_tool_call, unwrap_deferred_call
from app.agent.services.wrapped_arguments import ARGUMENTS_UNWRAPPED_KEY, unwrap_input_arguments
from app.primitives.tools import BaseTool
from app.tools.deferred_tool_constants import DEFERRED_CALL_KEY, DEFERRED_CALL_METADATA_KEY

__all__ = [
    "WIRE_CALL_KEY",
    "WIRE_CALL_METADATA_KEY",
    "call_run_metadata",
    "normalize_call_for_execution",
]

#: 改写后的调用上挂原样调用的键（``{"name", "args"}``）；工具 run metadata 里用同名键。
WIRE_CALL_KEY = "wire_call"
WIRE_CALL_METADATA_KEY = "wire_call"


def normalize_call_for_execution(call: Mapping[str, Any], tool_map: Mapping[str, BaseTool]) -> dict[str, Any]:
    """延迟调用换成真实工具、包进 input 的参数展开、旧工具名换新协议，并挂上原样调用。

    ``call_deferred_tool`` 本身和它的目标都可能被包一层，两处各展开一次。原样参数深拷贝一份，
    工具就地改写入参也不会改到回放用的那份。
    """
    normalized = normalize_legacy_tool_call(
        unwrap_input_arguments(unwrap_deferred_call(unwrap_input_arguments(call, tool_map)), tool_map)
    )
    raw_args = call.get("args")
    normalized[WIRE_CALL_KEY] = {
        "name": str(call.get("name") or ""),
        "args": copy.deepcopy(raw_args) if isinstance(raw_args, Mapping) else {},
    }
    return normalized


def call_run_metadata(tool_call: Mapping[str, Any]) -> dict[str, Any]:
    """归一后的调用写进工具 run metadata 的标记：延迟调用、参数展开、参数补值与原样调用。

    原样调用缺失时也写 None：子代理等嵌套 run 继承父级 metadata，不能让它的工具帧带上父调用。
    """
    wire = tool_call.get(WIRE_CALL_KEY)
    return {
        DEFERRED_CALL_METADATA_KEY: bool(tool_call.get(DEFERRED_CALL_KEY)),
        ARGUMENTS_UNWRAPPED_KEY: bool(tool_call.get(ARGUMENTS_UNWRAPPED_KEY)),
        ARGUMENTS_REPAIRED_FIELDS_KEY: repaired_fields(tool_call),
        WIRE_CALL_METADATA_KEY: dict(wire) if isinstance(wire, Mapping) else None,
    }
