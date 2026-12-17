"""Dev LLM 审计共享底座：开关、脱敏 / 截断与审计目录解析。

快照落盘（`audit`）与逐轮 SQLite 审计（`audit_db`）共用这里的 helper，
保证两条落地路径的脱敏规则与目录约定只有一处。
"""

from __future__ import annotations

import json
import logging
import os
import re
from pathlib import Path
from typing import Any

from app.primitives.messages import BaseMessage

logger = logging.getLogger(__name__)

AUDIT_DIR_NAME = "llm_payload_audit"
AUDIT_ENV_FLAG = "AGENT_LLM_AUDIT"

# 单条消息内容截断上限，避免把超大 tool result 落盘。
MAX_FIELD_CHARS = 4_000

_TRUTHY = {"1", "true", "yes", "on"}
_REDACTED = "[REDACTED]"

# (pattern, replacement) —— 捕获前缀的模式回填前缀；整体敏感串直接抹掉。
_REDACTIONS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(?i)(authorization\s*[:=]\s*)(?:bearer\s+)?[A-Za-z0-9._\-]+"), r"\1" + _REDACTED),
    (re.compile(r"(?i)(api[_-]?key\s*[\"']?\s*[:=]\s*[\"']?)[A-Za-z0-9._\-]{8,}"), r"\1" + _REDACTED),
    (re.compile(r"(?i)(\btoken\s*[\"']?\s*[:=]\s*[\"']?)[A-Za-z0-9._\-]{8,}"), r"\1" + _REDACTED),
    (re.compile(r"\bsk-[A-Za-z0-9]{16,}\b"), _REDACTED),
    (re.compile(r"\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b"), _REDACTED),
]


# 一次性提示标记：审计被跳过时在日志里说清原因。dev 复盘 llm_audit.db
# 没有近期 Claude 轮次,根因就是 AGENT_LLM_AUDIT 未开启但日志毫无线索,
# 排查被迫绕道猜测(可观测性要求:静默 no-op 必须至少自报一次)。
_audit_disabled_notified = False


def audit_enabled() -> bool:
    """Return True only when the dev audit env flag is explicitly truthy."""
    global _audit_disabled_notified
    enabled = os.environ.get(AUDIT_ENV_FLAG, "").strip().lower() in _TRUTHY
    if not enabled and not _audit_disabled_notified:
        _audit_disabled_notified = True
        logger.info(
            "LLM audit disabled (env %s not truthy); llm_audit.db / payload snapshots will not be written this session",
            AUDIT_ENV_FLAG,
        )
    return enabled


def _redact(text: str) -> str:
    for pattern, repl in _REDACTIONS:
        text = pattern.sub(repl, text)
    return text


def _scrub_field(value: Any) -> str:
    s = value if isinstance(value, str) else str(value)
    s = _redact(s)
    if len(s) > MAX_FIELD_CHARS:
        s = s[:MAX_FIELD_CHARS] + f"...[truncated {len(s) - MAX_FIELD_CHARS:,} chars]"
    return s


def _message_to_dict(msg: BaseMessage) -> dict[str, Any]:
    out: dict[str, Any] = {
        "type": msg.__class__.__name__,
        "content": _scrub_field(msg.content if isinstance(msg.content, str) else str(msg.content)),
    }
    tool_calls = getattr(msg, "tool_calls", None) or []
    if tool_calls:
        out["tool_calls"] = [
            {
                "name": tc.get("name", ""),
                "args": _scrub_field(json.dumps(tc.get("args", {}), ensure_ascii=False)),
            }
            for tc in tool_calls
            if isinstance(tc, dict)
        ]
    tool_call_id = getattr(msg, "tool_call_id", None)
    if tool_call_id:
        out["tool_call_id"] = tool_call_id
    return out


def _audit_dir() -> Path | None:
    from app.config import config

    base = config.cache_dir
    if not base:
        return None
    try:
        directory = Path(base).expanduser() / AUDIT_DIR_NAME
        directory.mkdir(parents=True, exist_ok=True)
        return directory
    except OSError:
        logger.debug("Could not create audit dir under %s", base, exc_info=True)
        return None
