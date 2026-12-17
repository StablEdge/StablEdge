"""Agent 循环里每一轮发给上游的全量上下文落盘，供相邻轮次逐条比对。

只在 `STABLEDGE_CAPTURE_LLM_PAYLOAD` 打开时写入。主对话按 thread 分目录、
按 round 递增；带 `purpose` 的辅助请求（标题、压缩旁路等）不进主序列，
避免把循环比对冲掉。
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from pathlib import Path
from typing import Any

from .capture_retention import maybe_prune
from .context import current_request_purpose

logger = logging.getLogger(__name__)

_LOCK = threading.Lock()
_SAFE_DIR = re.compile(r"[^A-Za-z0-9._-]+")


def _canonical_sha256(value: Any) -> str:
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, default=str)
    return "sha256:" + hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _message_chars(message: dict[str, Any]) -> int:
    content = message.get("content")
    if isinstance(content, str):
        return len(content)
    if content is None:
        return 0
    return len(json.dumps(content, ensure_ascii=False, default=str))


def _safe_thread_dir(conversation_id: str) -> str:
    cleaned = _SAFE_DIR.sub("_", (conversation_id or "unknown").strip())[:120]
    return cleaned or "unknown"


def build_compare_index(payload: dict[str, Any]) -> dict[str, Any]:
    """从即将发出的 payload 抽出可逐轮 diff 的摘要，不截断原文。"""
    raw_messages = payload.get("messages")
    messages: list[Any] = raw_messages if isinstance(raw_messages, list) else []
    rows: list[dict[str, Any]] = []
    for index, message in enumerate(messages):
        if not isinstance(message, dict):
            message = {"_invalid": str(message)}
        rows.append(
            {
                "i": index,
                "role": str(message.get("role") or ""),
                "chars": _message_chars(message),
                "sha256": _canonical_sha256(message),
            }
        )
    raw_extra = payload.get("extra")
    extra: dict[str, Any] = raw_extra if isinstance(raw_extra, dict) else {}
    tools = extra.get("tools") or []
    raw_meta = payload.get("context_meta")
    context_meta: dict[str, Any] = raw_meta if isinstance(raw_meta, dict) else {}
    system_row = next((row for row in rows if row["role"] == "system"), None)
    return {
        "conversation_id": payload.get("conversation_id") or "",
        "cache_epoch": payload.get("cache_epoch"),
        "message_count": len(rows),
        "system": system_row,
        "system_fingerprint": context_meta.get("system_fingerprint"),
        "tools_fingerprint": context_meta.get("tools_fingerprint"),
        "history_prefix_fingerprint": context_meta.get("history_prefix_fingerprint"),
        "structure_fingerprint": context_meta.get("structure_fingerprint"),
        "skill_system_chars": context_meta.get("skill_system_chars"),
        "skill_tool_message_chars": context_meta.get("skill_tool_message_chars"),
        "cache_boundary_reasons": context_meta.get("cache_boundary_reasons") or [],
        "tools_count": len(tools) if isinstance(tools, list) else 0,
        "tools_sha256": _canonical_sha256(tools),
        "messages": rows,
    }


def diff_compare(previous: dict[str, Any] | None, current: dict[str, Any]) -> dict[str, Any]:
    """标出相对上一轮：system 是否变、前缀从哪一条开始漂、新增了哪些下标。"""
    prev_rows = list((previous or {}).get("messages") or [])
    curr_rows = list(current.get("messages") or [])
    first_changed: int | None = None
    limit = min(len(prev_rows), len(curr_rows))
    for index in range(limit):
        if prev_rows[index].get("sha256") != curr_rows[index].get("sha256"):
            first_changed = index
            break
    if first_changed is None and len(prev_rows) > len(curr_rows):
        first_changed = len(curr_rows)
    appended = list(range(len(prev_rows), len(curr_rows))) if len(curr_rows) > len(prev_rows) else []
    prev_system = ((previous or {}).get("system") or {}).get("sha256")
    curr_system = (current.get("system") or {}).get("sha256")
    return {
        "cache_epoch_previous": (previous or {}).get("cache_epoch"),
        "cache_epoch_current": current.get("cache_epoch"),
        "message_count_delta": int(current.get("message_count") or 0) - int((previous or {}).get("message_count") or 0),
        "system_changed": bool(previous) and prev_system != curr_system,
        "tools_changed": bool(previous) and (previous or {}).get("tools_sha256") != current.get("tools_sha256"),
        "first_changed_index": first_changed,
        "appended_indexes": appended,
        "prefix_stable": first_changed is None,
    }


def _read_index(index_path: Path) -> dict[str, Any]:
    if not index_path.is_file():
        return {"thread_id": "", "rounds": []}
    try:
        loaded = json.loads(index_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"thread_id": "", "rounds": []}
    if not isinstance(loaded, dict):
        return {"thread_id": "", "rounds": []}
    loaded.setdefault("rounds", [])
    if not isinstance(loaded["rounds"], list):
        loaded["rounds"] = []
    return loaded


def dump_full_context(out_dir: Path, payload: dict[str, Any], *, url: str, stream: bool) -> Path | None:
    """把这一轮完整 payload 落到 thread 目录，并更新可比对的 index.json。"""
    if current_request_purpose.get() is not None:
        return None
    conversation_id = str(payload.get("conversation_id") or "unknown")
    thread_dir = out_dir / _safe_thread_dir(conversation_id)
    with _LOCK:
        thread_dir.mkdir(parents=True, exist_ok=True)
        index_path = thread_dir / "index.json"
        index = _read_index(index_path)
        index["thread_id"] = conversation_id
        previous_compare = None
        if index["rounds"]:
            prev_file = thread_dir / str(index["rounds"][-1].get("file") or "")
            if prev_file.is_file():
                try:
                    previous_compare = json.loads(prev_file.read_text(encoding="utf-8")).get("compare")
                except (OSError, json.JSONDecodeError):
                    previous_compare = None
        compare = build_compare_index(payload)
        compare["changed_from_previous"] = diff_compare(previous_compare, compare)
        round_no = len(index["rounds"]) + 1
        filename = f"round-{round_no:04d}.json"
        compare["round"] = round_no
        compare["captured_at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        body = {
            "compare": compare,
            "url": url,
            "stream": stream,
            "payload": payload,
        }
        out_path = thread_dir / filename
        out_path.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
        index["rounds"].append(
            {
                "round": round_no,
                "file": filename,
                "captured_at": compare["captured_at"],
                "cache_epoch": compare.get("cache_epoch"),
                "message_count": compare.get("message_count"),
                "system_changed": compare["changed_from_previous"]["system_changed"],
                "tools_changed": compare["changed_from_previous"]["tools_changed"],
                "prefix_stable": compare["changed_from_previous"]["prefix_stable"],
                "first_changed_index": compare["changed_from_previous"]["first_changed_index"],
                "appended_indexes": compare["changed_from_previous"]["appended_indexes"],
                "cache_boundary_reasons": compare.get("cache_boundary_reasons") or [],
            }
        )
        index_path.write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8")
        # 在锁里裁剪：别的线程不会正往要删的目录里写 round / index。
        maybe_prune(out_dir, thread_dir)
        return out_path


def record_round_usage(round_path: Path, usage: dict[str, Any]) -> bool:
    """请求结束后把上游返回的用量（含缓存读写 token）补记到这一轮的 index 条目。

    只改 index、不重写体积大的 round 文件；找不到对应条目（目录被清理）时返回 False。
    """
    index_path = round_path.parent / "index.json"
    with _LOCK:
        index = _read_index(index_path)
        entry = next((row for row in index["rounds"] if row.get("file") == round_path.name), None)
        if entry is None:
            return False
        entry["usage"] = dict(usage)
        index_path.write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8")
        return True


def message_usage(message: Any) -> dict[str, Any] | None:
    """上游规范 usage 挂在 `response_metadata["usage"]`（见 `stream_events._usage_chunk`）。"""
    meta = getattr(message, "response_metadata", None)
    usage = meta.get("usage") if isinstance(meta, dict) else None
    return usage if isinstance(usage, dict) and usage else None


def note_capture_usage(round_path: Path | None, usage: dict[str, Any] | None) -> None:
    """记录没打开、或上游没回用量时什么都不做；补记失败只记日志，不影响请求本身。"""
    if round_path is None or usage is None:
        return
    try:
        record_round_usage(round_path, usage)
    except Exception:
        logger.warning("Failed to record LLM capture usage", exc_info=True)


TOOL_DELTAS_SUFFIX = ".tool_deltas.jsonl"


def note_capture_tool_deltas(round_path: Path | None, event: dict[str, Any]) -> None:
    """记录开关打开时，把上游原样下发的 tool_call 增量逐帧追加到这一轮旁边的 jsonl。

    用于坐实空字符串参数是在模型网关还是模型输出里丢的（2026-10-26 死循环 §5 第 5 项）：
    这里记的是 sidecar 收到、尚未修复的原始片段。只在用户主动开启记录时写盘。
    """
    tool_calls = event.get("tool_calls") if event.get("type") == "delta" else None
    if round_path is None or not tool_calls:
        return
    try:
        with open(round_path.with_name(round_path.stem + TOOL_DELTAS_SUFFIX), "a", encoding="utf-8") as fh:
            fh.write(json.dumps(tool_calls, ensure_ascii=False) + "\n")
    except Exception:
        logger.warning("Failed to record LLM tool_call deltas", exc_info=True)
