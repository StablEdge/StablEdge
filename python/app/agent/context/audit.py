"""Dev-only LLM payload / compaction audit snapshots.

Writes structured JSON snapshots of the messages crossing the compaction
boundary and the final model payload, so we never again have to inject a
temporary debug HTTP route to inspect what the model actually received.

Design constraints (per docs/工程化强制性要求.md, docs/工程化落地标准.md):
- Disabled by default; enabled only via the ``AGENT_LLM_AUDIT`` env flag (dev).
- Append-only side files under ``<cache_dir>/llm_payload_audit/``; never touch
  ``user.db`` and always safe to delete (可回滚).
- Secrets (tokens / api keys / JWTs) are redacted and every field is truncated;
  the whole snapshot is size-capped (脱敏 + 截断 + 大小上限).
- All thresholds / names / the env flag are constants (零魔法值).

Layout: ``audit_base`` (flag / redaction / audit dir), ``audit_db`` (per-turn SQLite
tables), and this module (payload snapshots + the public entry point re-exporting both).
"""

from __future__ import annotations

import json
import logging
import re
import time
from pathlib import Path
from typing import Any

from app.agent.context.audit_base import (
    AUDIT_DIR_NAME,
    AUDIT_ENV_FLAG,
    MAX_FIELD_CHARS,
    _audit_dir,
    _message_to_dict,
    _scrub_field,
    audit_enabled,
)
from app.agent.context.audit_db import (
    AUDIT_DB_FILE,
    AUDIT_SCHEMA_VERSION,
    MAX_AUDIT_ROWS,
    MAX_DB_FIELD_CHARS,
    record_compaction,
    record_llm_retry,
    record_subagent_run,
    record_turn,
)
from app.primitives.messages import BaseMessage

__all__ = [
    "AUDIT_DB_FILE",
    "AUDIT_DIR_NAME",
    "AUDIT_ENV_FLAG",
    "AUDIT_FILE_SUFFIX",
    "AUDIT_SCHEMA_VERSION",
    "MAX_AUDIT_ROWS",
    "MAX_DB_FIELD_CHARS",
    "MAX_FIELD_CHARS",
    "MAX_SNAPSHOT_CHARS",
    "MAX_SNAPSHOT_FILES",
    "STAGE_FINAL_PAYLOAD",
    "STAGE_POST_COMPACT",
    "STAGE_PRE_COMPACT",
    "VALID_STAGES",
    "audit_enabled",
    "record_compaction",
    "record_llm_retry",
    "record_snapshot",
    "record_subagent_run",
    "record_turn",
]

logger = logging.getLogger(__name__)

AUDIT_FILE_SUFFIX = ".json"

# 单个快照文件总字符上限。
MAX_SNAPSHOT_CHARS = 1_000_000
# 审计目录最多保留的快照文件数（超出按时间淘汰最旧）。
MAX_SNAPSHOT_FILES = 200

STAGE_PRE_COMPACT = "pre_compact"
STAGE_POST_COMPACT = "post_compact"
STAGE_FINAL_PAYLOAD = "final_payload"
VALID_STAGES = (STAGE_PRE_COMPACT, STAGE_POST_COMPACT, STAGE_FINAL_PAYLOAD)


def _enforce_file_cap(directory: Path) -> None:
    files = sorted(directory.glob(f"*{AUDIT_FILE_SUFFIX}"), key=lambda p: p.stat().st_mtime)
    excess = len(files) - MAX_SNAPSHOT_FILES
    for stale in files[:excess] if excess > 0 else []:
        try:
            stale.unlink()
        except OSError:
            logger.debug("Could not prune audit file %s", stale, exc_info=True)


def _safe_token(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", value)[:64]


def record_snapshot(
    stage: str,
    messages: list[BaseMessage],
    *,
    thread_id: str = "",
    system_content: str | None = None,
    extra: dict[str, Any] | None = None,
) -> Path | None:
    """Persist a redacted, truncated snapshot of *messages* for a pipeline stage.

    No-op (returns None) unless the dev audit flag is enabled and a cache dir is
    available. Never raises — auditing must not break the agent loop.
    """
    if not audit_enabled():
        return None
    if stage not in VALID_STAGES:
        logger.debug("Ignoring unknown audit stage %s", stage)
        return None

    try:
        directory = _audit_dir()
        if directory is None:
            return None

        payload: dict[str, Any] = {
            "stage": stage,
            "thread_id": thread_id,
            "timestamp": time.time(),
            "message_count": len(messages),
            "messages": [_message_to_dict(m) for m in messages],
        }
        if system_content is not None:
            payload["system_prompt"] = _scrub_field(system_content)
        if extra:
            payload["extra"] = {k: _scrub_field(v) for k, v in extra.items()}

        text = json.dumps(payload, ensure_ascii=False, indent=2)
        if len(text) > MAX_SNAPSHOT_CHARS:
            text = text[:MAX_SNAPSHOT_CHARS] + "\n...[snapshot truncated]"

        fname = f"{int(time.time() * 1000)}-{_safe_token(thread_id) or 'thread'}-{stage}{AUDIT_FILE_SUFFIX}"
        target = directory / fname
        target.write_text(text, encoding="utf-8")
        _enforce_file_cap(directory)
        logger.debug("Wrote LLM audit snapshot %s", target)
        return target
    except Exception:
        logger.debug("Failed to write LLM audit snapshot (stage=%s)", stage, exc_info=True)
        return None
