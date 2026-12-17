"""Task Builder 的画布操作与测试运行 RPC 工具。"""

from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_TASK_GRAPH_OP
from app.primitives.tools import tool
from app.task_builder.constants import (
    OP_GRAPH_ADD_NODE,
    OP_GRAPH_CONNECT,
    OP_GRAPH_DISCONNECT,
    OP_GRAPH_REMOVE_NODE,
    OP_GRAPH_RUN_RESULT,
    OP_GRAPH_RUN_TASK,
    OP_GRAPH_SET_TASK_META,
    OP_GRAPH_SNAPSHOT,
    OP_GRAPH_UPDATE_NODE_CONFIG,
    OP_TASK_LIST,
    OP_TASK_NEW,
    OP_TASK_OPEN,
    TASK_GRAPH_OPERATION_TIMEOUT_SECONDS,
)

logger = logging.getLogger(__name__)


@dataclass
class _PendingOperation:
    event: asyncio.Event = field(default_factory=asyncio.Event)
    success: bool = False
    result: dict[str, Any] = field(default_factory=dict)
    error: str = ""


_pending: dict[str, _PendingOperation] = {}


def submit_task_graph_result(
    operation_id: str,
    *,
    success: bool,
    result: dict[str, Any] | None = None,
    error: str = "",
) -> bool:
    """提交前端画布 RPC 结果；未知或已超时的 operation 返回 False。"""
    entry = _pending.get(operation_id)
    if entry is None:
        logger.warning("Unknown task graph operation_id: %s", operation_id)
        return False
    entry.success = success
    entry.result = result or {}
    entry.error = error
    entry.event.set()
    return True


async def _dispatch_operation(operation: str, arguments: dict[str, Any]) -> str:
    operation_id = uuid4().hex
    pending = _PendingOperation()
    _pending[operation_id] = pending
    try:
        await dispatch(
            CUSTOM_EVENT_TASK_GRAPH_OP,
            {
                "operation_id": operation_id,
                "operation": operation,
                "arguments": arguments,
            },
            strict=True,
        )
        await asyncio.wait_for(
            pending.event.wait(),
            timeout=TASK_GRAPH_OPERATION_TIMEOUT_SECONDS,
        )
    except TimeoutError:
        logger.warning("Task graph operation timed out: %s (%s)", operation_id, operation)
        return json.dumps(
            {
                "success": False,
                "error": f"Task graph operation timed out: {operation}",
            },
            ensure_ascii=False,
        )
    finally:
        _pending.pop(operation_id, None)

    return json.dumps(
        {
            "success": pending.success,
            "result": pending.result,
            "error": pending.error,
        },
        ensure_ascii=False,
    )


@tool
async def graph_snapshot() -> str:
    """Read the latest snapshot of the task canvas: nodes, edges and task metadata."""
    return await _dispatch_operation(OP_GRAPH_SNAPSHOT, {})


@tool
async def graph_add_node(
    node_type: str,
    node_config: dict,
    after: str | None = None,
) -> str:
    """Add a node declared in the schema; container nodes can carry a full subgraph in node_config.subgraph. after only tries to connect the first port."""
    return await _dispatch_operation(
        OP_GRAPH_ADD_NODE,
        {"node_type": node_type, "config": node_config, "after": after},
    )


@tool
async def graph_remove_node(node_id: str) -> str:
    """Delete the given node and its connected edges."""
    return await _dispatch_operation(OP_GRAPH_REMOVE_NODE, {"node_id": node_id})


@tool
async def graph_update_node_config(node_id: str, patch: dict) -> str:
    """Update node config with a shallow-merge patch; a subgraph patch for iteration/loop must be a complete acyclic graph with start/end."""
    return await _dispatch_operation(
        OP_GRAPH_UPDATE_NODE_CONFIG,
        {"node_id": node_id, "patch": patch},
    )


@tool
async def graph_connect(
    from_node: str,
    from_port: str,
    to_node: str,
    to_port: str,
) -> str:
    """Create a connection by node and port; the frontend validates ports and cycles."""
    return await _dispatch_operation(
        OP_GRAPH_CONNECT,
        {
            "from_node": from_node,
            "from_port": from_port,
            "to_node": to_node,
            "to_port": to_port,
        },
    )


@tool
async def graph_disconnect(
    from_node: str,
    from_port: str,
    to_node: str,
    to_port: str,
) -> str:
    """Delete the connection matching the nodes and ports."""
    return await _dispatch_operation(
        OP_GRAPH_DISCONNECT,
        {
            "from_node": from_node,
            "from_port": from_port,
            "to_node": to_node,
            "to_port": to_port,
        },
    )


@tool
async def graph_set_task_meta(
    name: str | None = None,
    description: str | None = None,
    schedule: dict | None = None,
) -> str:
    """Update metadata; schedule uses kind/expr/enabled, where kind is none/interval/daily.

    For a fixed monthly time use kind=daily, expr=monthly:<day>@<lead_days>@<HH:mm>.
    """
    return await _dispatch_operation(
        OP_GRAPH_SET_TASK_META,
        {"name": name, "description": description, "schedule": schedule},
    )


@tool
async def graph_run_task() -> str:
    """Save and run; conditions run only the active branch, start inputs use defaults; at most 5 runs per session."""
    return await _dispatch_operation(OP_GRAPH_RUN_TASK, {})


@tool
async def graph_run_result(node_id: str | None = None) -> str:
    """Read the latest test run result; pass node_id to focus on one node's details."""
    return await _dispatch_operation(OP_GRAPH_RUN_RESULT, {"node_id": node_id})


@tool
async def task_list() -> str:
    """List this session's task drafts (including the current task) and the tasks saved in Task Center."""
    return await _dispatch_operation(OP_TASK_LIST, {})


@tool
async def task_new(name: str | None = None) -> str:
    """Create a blank task (start/end only) and make it the current task; later graph_* calls apply to it."""
    return await _dispatch_operation(OP_TASK_NEW, {"name": name})


@tool
async def task_open(task_id: str) -> str:
    """Switch the current task: drafts in this session switch directly, and Task Center tasks load as drafts; returns its graph snapshot."""
    return await _dispatch_operation(OP_TASK_OPEN, {"task_id": task_id})


ALL_TASK_GRAPH_TOOLS = [
    graph_snapshot,
    graph_add_node,
    graph_remove_node,
    graph_update_node_config,
    graph_connect,
    graph_disconnect,
    graph_set_task_meta,
    graph_run_task,
    graph_run_result,
    task_list,
    task_new,
    task_open,
]
