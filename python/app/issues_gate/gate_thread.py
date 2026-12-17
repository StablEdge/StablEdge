"""对外发消息守门（Q136-C9 P2）的 sidecar 侧：给宿主带「判任务约束用的 thread」。

浏览器与 MCP 请求的 ``thread_id`` 在子代理里是宿主没登记的 ``subagent-…``，严格归属链判不出来。
所以写动作与 MCP 调用另带 ``gate_thread_id``，取值与 shell / 终端一致（``fs_scope_thread_id()``：
工作树作用域优先，其余回落父对话）；宿主只用它判约束，原 ``thread_id`` 照旧用于浏览器隔离与审计。
字段名与宿主 ``CallRequest.gate_thread_id`` / ``browser_tool`` 写请求同名。
"""

from __future__ import annotations

from typing import Any

from app.runtime.context import fs_scope_thread_id

#: 请求体字段名（宿主 ``src-tauri/src/issues/external_gate.rs`` 同名）。
GATE_THREAD_ID_FIELD = "gate_thread_id"


def gate_thread_id() -> str:
    """判约束用的 thread；拿不到时给空串（只供本进程判断用，不要原样发给宿主）。"""
    return (fs_scope_thread_id() or "").strip()


def with_gate_thread(payload: dict[str, Any]) -> dict[str, Any]:
    """有作用域时把 ``gate_thread_id`` 写进请求体并返回同一个 dict。

    没有作用域时不写这个键（Q315 后续）：宿主字段是可选的，缺省时按请求的 ``thread_id`` 判；
    发空串会让「没带会话」看起来像带了一个会话，口径不清。
    """
    gate = gate_thread_id()
    if gate:
        payload[GATE_THREAD_ID_FIELD] = gate
    else:
        payload.pop(GATE_THREAD_ID_FIELD, None)
    return payload
