"""临时取证：按"模式 / 调用角色 / 用途"去重落盘每一种 system prompt。

`STABLEDGE_DUMP_SYSTEM_PROMPTS=1` 时启用，写到 `$STABLEDGE_LOG_DIR/system-prompts/`
（未设日志目录时落 `docs/system-prompts/`）。同一分类下 system 正文相同只写一次；
每份附带工具清单与末条 user 消息原文，用来盘点 system 与用户消息里的注入段。
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

from .context import current_request_purpose

logger = logging.getLogger(__name__)

DUMP_ENV = "STABLEDGE_DUMP_SYSTEM_PROMPTS"
_LOCK = threading.Lock()
_SAFE = re.compile(r"[^A-Za-z0-9._-]+")


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                parts.append(str(block.get("text") or ""))
            else:
                parts.append(f"[{block.get('type') if isinstance(block, dict) else type(block).__name__} 块]")
        return "\n".join(parts)
    return "" if content is None else json.dumps(content, ensure_ascii=False, default=str)


def _label(payload: dict[str, Any]) -> str:
    meta = payload.get("context_meta") if isinstance(payload.get("context_meta"), dict) else {}
    extra = payload.get("extra") if isinstance(payload.get("extra"), dict) else {}
    parts = [
        str(meta.get("mode_signature") or "no-meta"),
        str(meta.get("request_role") or "main"),
        str(extra.get("purpose") or current_request_purpose.get() or ""),
    ]
    return _SAFE.sub("_", "__".join(p for p in parts if p))[:120]


def _out_dir() -> Path:
    log_dir = os.environ.get("STABLEDGE_LOG_DIR")
    return Path(log_dir) / "system-prompts" if log_dir else Path("docs/system-prompts")


def _render(label: str, payload: dict[str, Any], system: str, others: list[str], last_user: str, tools: list) -> str:
    lines = [
        f"# {label}",
        "",
        f"- model_key: {payload.get('model_key')}",
        f"- conversation_id: {payload.get('conversation_id') or ''}",
        f"- captured_at: {time.strftime('%Y-%m-%dT%H:%M:%S%z')}",
        f"- system chars: {len(system)}",
        f"- tools: {len(tools)}",
        "",
        "## system",
        "",
        system,
    ]
    for index, other in enumerate(others, 1):
        lines += ["", f"## 其他 system 消息 {index}", "", other]
    lines += ["", "## 末条 user 消息（发出时原文）", "", last_user, "", "## 工具"]
    for tool in tools:
        fn = tool.get("function", tool) if isinstance(tool, dict) else {}
        lines += ["", f"### {fn.get('name')}", "", str(fn.get("description") or "")]
    return "\n".join(lines) + "\n"


def dump_system_prompt(payload: dict[str, Any]) -> None:
    if not os.environ.get(DUMP_ENV):
        return
    try:
        messages = [m for m in payload.get("messages") or [] if isinstance(m, dict)]
        systems = [_text(m.get("content")) for m in messages if m.get("role") == "system"]
        system = systems[0] if systems else ""
        users = [m for m in messages if m.get("role") in ("user", "human")]
        last_user = _text(users[-1].get("content")) if users else ""
        extra = payload.get("extra") if isinstance(payload.get("extra"), dict) else {}
        tools = extra.get("tools") if isinstance(extra.get("tools"), list) else []
        label = _label(payload)
        sha = hashlib.sha256(system.encode("utf-8")).hexdigest()[:12]
        out_dir = _out_dir() / label
        out_path = out_dir / f"{sha}.md"
        with _LOCK:
            if out_path.exists():
                return
            out_dir.mkdir(parents=True, exist_ok=True)
            out_path.write_text(_render(label, payload, system, systems[1:], last_user, tools), encoding="utf-8")
            (out_dir / f"{sha}.tools.json").write_text(
                json.dumps(tools, ensure_ascii=False, indent=2), encoding="utf-8"
            )
        logger.warning("Dumped system prompt: %s", out_path)
    except Exception:
        logger.warning("Failed to dump system prompt", exc_info=True)
