"""`conversation(action="status")`：合并宿主事实与本进程运行态，给出对话此刻的状态（需求 §四十七）。

宿主（``/secure/recall/conversation/status``）只读库：可见性、错误条报告、最近一轮的中断记录、
最近活动时间、忙碌的常驻终端数。主轮 / 子代理 / 后台等待 / 待用户处理在 sidecar 内存里，
由 ``thread_runtime_snapshot`` 读。优先级 active > interrupted > idle：

- active：主轮在跑、有子代理、有后台终端或 CI 等待、或有卡片等用户处理；``shells_busy`` 只作参考。
- interrupted：有错误条报告，或中断记录不是「正在跑的这一轮」（记录仍是 running 而本进程没有
  在途流，即应用中途退出，原因记为 ``app_exit``）。
- idle：其余。

``error`` 是宿主存的错误条报告原样（键与红色错误条「复制详情」逐行一致）；active 时若残留也带上。
``last_activity_at`` 恒在，为 UTC ISO 8601 字符串，宿主没有时间时为 null。

0.4.6 起可见对话另带（没有就不输出该键）：

- ``todo``：清单进度。本进程 ``todo_write`` 记下的优先（``thread_todo_cache``），没有或更旧时用宿主库里的 todo_list 段。
- ``last_reply``：宿主给的最后一段助手回复（后 200 字符，超长开头加「…」；``kind`` 为 final / progress）。
- ``waiting_on``：正在等谁的明细——本进程的提问卡、确认卡、子代理、后台等待（``thread_waiting_on``），加宿主给的
  ``peer_replies``（本对话发出、还没收到回复的跨对话消息）。``peer_replies`` 只作参考，不让对话算 active。
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from app.agent.services.thread_runtime_constants import FIELD_PEER_REPLIES, FIELD_WAITING_ON
from app.agent.services.thread_runtime_state import ThreadRuntimeSnapshot, thread_runtime_snapshot
from app.agent.services.thread_todo_cache import FIELD_AT_MS, latest_progress
from app.agent.services.thread_waiting_on import thread_waiting_on
from app.security_proxy import RustSecurityProxy
from app.tools.conversation_constants import (
    CONVERSATION_STATUS_MAX_THREADS,
    INTERRUPT_REASON_APP_EXIT,
    STATE_ACTIVE,
    STATE_IDLE,
    STATE_INTERRUPTED,
)
from app.tools.conversation_recall_format import describe_recall_error

#: 宿主事实条目里的键；与 Host `ThreadStatusFacts` / `InterruptFacts` 序列化字段一致。
_FACT_THREAD_ID = "thread_id"
_FACT_VISIBLE = "visible"
_FACT_CODE = "code"
_FACT_WORKSPACE = "workspace_uuid"
_FACT_ERROR = "error"
_FACT_INTERRUPT = "interrupt"
_FACT_LAST_ACTIVITY_MS = "last_activity_at_ms"
_FACT_SHELLS_BUSY = "shells_busy"
_FACT_TODO = "todo"
_FACT_LAST_REPLY = "last_reply"
_FACT_PEER_REPLIES = FIELD_PEER_REPLIES
#: 宿主毫秒时间字段 → 对外 ISO 字段。
_AT = "at"
_SENT_AT_MS = "sent_at_ms"
_SENT_AT = "sent_at"
_INTERRUPT_REASON = "reason"
_INTERRUPT_AT_MS = "at_ms"
_INTERRUPT_RUNNING = "running"
#: 宿主条目缺 code 时的兜底；与 Host `CONVERSATION_NOT_VISIBLE` 一致。
_CODE_NOT_VISIBLE = "CONVERSATION_NOT_VISIBLE"

_MS_PER_SECOND = 1000
_ERROR_PREFIX = "conversation_status failed"


def normalize_thread_ids(thread_id: str | list[str]) -> list[str]:
    """去首尾空白、去空串、按出现顺序去重；为空或超过上限时报 ``ValueError``。"""
    raw = [thread_id] if isinstance(thread_id, str) else list(thread_id)
    ids = list(dict.fromkeys(item.strip() for item in raw if item.strip()))
    if not ids:
        raise ValueError("thread_id is required")
    if len(ids) > CONVERSATION_STATUS_MAX_THREADS:
        raise ValueError(f"at most {CONVERSATION_STATUS_MAX_THREADS} thread_ids per call")
    return ids


def _iso_from_ms(value: object) -> str | None:
    """宿主毫秒时间 → UTC ISO；非正数或超出平台时间范围（Windows 报 ``[Errno 22]``）时为 ``None``，不让整条失败。"""
    if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
        return None
    try:
        return datetime.fromtimestamp(value / _MS_PER_SECOND, tz=UTC).isoformat(timespec="milliseconds")
    except (OverflowError, OSError, ValueError):
        return None


def _is_active(snapshot: ThreadRuntimeSnapshot) -> bool:
    return bool(
        snapshot.turn_running
        or snapshot.subagents
        or snapshot.terminals
        or snapshot.ci_waits
        or snapshot.waiting_user.total
    )


def _settled_interrupt(facts: dict[str, Any], turn_running: bool) -> dict[str, Any] | None:
    """宿主中断记录里真正结束了的那一轮；正在跑的这一轮不算中断。"""
    record = facts.get(_FACT_INTERRUPT)
    if not isinstance(record, dict):
        return None
    running = bool(record.get(_INTERRUPT_RUNNING))
    if running and turn_running:
        return None
    reason = INTERRUPT_REASON_APP_EXIT if running else str(record.get(_INTERRUPT_REASON) or "")
    return {_INTERRUPT_REASON: reason, "at": _iso_from_ms(record.get(_INTERRUPT_AT_MS))}


def merge_thread_status(facts: dict[str, Any], snapshot: ThreadRuntimeSnapshot) -> dict[str, Any]:
    """一个可见对话的宿主事实 + 运行态 → 对外条目。"""
    thread_id = str(facts.get(_FACT_THREAD_ID) or "")
    error = facts.get(_FACT_ERROR) if isinstance(facts.get(_FACT_ERROR), dict) else None
    item: dict[str, Any] = {_FACT_THREAD_ID: thread_id, _FACT_WORKSPACE: facts.get(_FACT_WORKSPACE)}
    if _is_active(snapshot):
        reasons = snapshot.to_dict()
        reasons[_FACT_SHELLS_BUSY] = int(facts.get(_FACT_SHELLS_BUSY) or 0)
        item.update({"state": STATE_ACTIVE, "reasons": reasons})
        if error is not None:
            item[_FACT_ERROR] = error
    else:
        interrupt = _settled_interrupt(facts, snapshot.turn_running)
        if error is not None or interrupt is not None:
            item.update({"state": STATE_INTERRUPTED, _FACT_ERROR: error})
            if interrupt is not None:
                item[_FACT_INTERRUPT] = interrupt
        else:
            item["state"] = STATE_IDLE
    item["last_activity_at"] = _iso_from_ms(facts.get(_FACT_LAST_ACTIVITY_MS))
    return item


def _with_iso(entry: dict[str, Any], ms_key: str, iso_key: str) -> dict[str, Any]:
    """把宿主 / 快路径条目里的毫秒时间换成 UTC ISO 字符串；没有时间就不输出该键。"""
    out = {key: value for key, value in entry.items() if key != ms_key}
    at = _iso_from_ms(entry.get(ms_key))
    if at is not None:
        out[iso_key] = at
    return out


def _ms(entry: dict[str, Any]) -> int:
    value = entry.get(FIELD_AT_MS)
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def _pick_todo(memory: dict[str, Any] | None, host: object) -> dict[str, Any] | None:
    """内存快路径优先；宿主的更新（如重启前写的比内存还晚）或内存没有时用宿主的。"""
    stored = host if isinstance(host, dict) else None
    if memory is None or (stored is not None and _ms(stored) > _ms(memory)):
        return stored
    return memory


def attach_progress(
    item: dict[str, Any],
    facts: dict[str, Any],
    todo: dict[str, Any] | None,
    waiting_on: dict[str, list[dict[str, Any]]],
) -> dict[str, Any]:
    """给可见对话条目补 ``todo`` / ``last_reply`` / ``waiting_on``（空的不输出）。"""
    picked = _pick_todo(todo, facts.get(_FACT_TODO))
    if picked is not None:
        item[_FACT_TODO] = _with_iso(picked, FIELD_AT_MS, _AT)
    reply = facts.get(_FACT_LAST_REPLY)
    if isinstance(reply, dict):
        item[_FACT_LAST_REPLY] = _with_iso(reply, FIELD_AT_MS, _AT)
    waiting = dict(waiting_on)
    peers = facts.get(_FACT_PEER_REPLIES)
    if isinstance(peers, list) and peers:
        waiting[FIELD_PEER_REPLIES] = [_with_iso(p, _SENT_AT_MS, _SENT_AT) for p in peers if isinstance(p, dict)]
    if waiting:
        item[FIELD_WAITING_ON] = waiting
    return item


def _status_item(facts: object) -> dict[str, Any]:
    if not isinstance(facts, dict):
        raise ValueError("Host returned an incompatible status entry")
    thread_id = str(facts.get(_FACT_THREAD_ID) or "")
    if not facts.get(_FACT_VISIBLE):
        return {_FACT_THREAD_ID: thread_id, _FACT_CODE: str(facts.get(_FACT_CODE) or _CODE_NOT_VISIBLE)}
    item = merge_thread_status(facts, thread_runtime_snapshot(thread_id))
    return attach_progress(item, facts, latest_progress(thread_id), thread_waiting_on(thread_id))


async def conversation_status(proxy: RustSecurityProxy, thread_id: str | list[str]) -> str:
    """查一个或多个对话的状态，返回 ``{"threads": [...]}`` JSON；失败返回 ``conversation_status failed: …``。"""
    try:
        ids = normalize_thread_ids(thread_id)
        result = await proxy.conversation_status({"thread_ids": ids})
        entries = result.get("threads")
        if not isinstance(entries, list):
            return f"{_ERROR_PREFIX}: Host returned an incompatible status protocol"
        return json.dumps({"threads": [_status_item(entry) for entry in entries]}, ensure_ascii=False)
    except Exception as error:
        return describe_recall_error(_ERROR_PREFIX, error)
