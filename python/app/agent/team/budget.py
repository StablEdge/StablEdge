"""团队 token 预算：这一轮负责人和各成员合计用了多少。

用量取自 sidecar 自己的 ``llm_usage.db``（每次 LLM 返回写一行，见 ``usage_log``），
口径与用量环的累计一致：每次调用的 ``context_tokens`` 求和。负责人记在办公室线程下，
成员记在各自的隐藏线程下。写入在后台排队，刚返回的那次调用可能还没算进来，差一次调用不影响收尾提醒。
"""

from __future__ import annotations

import asyncio
import logging
import sqlite3
from pathlib import Path
from typing import Any

from app.agent.context.usage_log import USAGE_DB_FILE
from app.agent.team.constants import BUDGET_UNLIMITED, ROUND_STARTED_KEY
from app.agent.team.member_run import member_thread_id

logger = logging.getLogger(__name__)

_SPENT_SQL = "SELECT COALESCE(SUM(context_tokens), 0) FROM llm_call_usage WHERE ts >= ? AND thread_id IN ({})"


def _usage_db() -> Path | None:
    from app.config import config

    base = config.user_root or config.cache_dir
    path = Path(base).expanduser() / USAGE_DB_FILE if base else None
    return path if path is not None and path.exists() else None


def _sum_tokens(db: Path, thread_ids: list[str], since: float) -> int:
    conn = sqlite3.connect(f"{db.as_uri()}?mode=ro", uri=True, timeout=1.0)
    try:
        row = conn.execute(_SPENT_SQL.format(",".join("?" * len(thread_ids))), (since, *thread_ids)).fetchone()
    finally:
        conn.close()
    return int(row[0] or 0) if row else 0


def round_threads(team: dict[str, Any], thread_id: str) -> list[str]:
    return [thread_id, *(member_thread_id(thread_id, str(m["id"])) for m in team.get("members") or [])]


async def spent_tokens(team: dict[str, Any], thread_id: str) -> int:
    """这一轮到现在用掉的 token；读不到用量库时按 0 算，不拦负责人。"""
    db = _usage_db()
    since = float(team.get(ROUND_STARTED_KEY) or 0)
    if db is None or since <= 0:
        return 0
    try:
        return await asyncio.to_thread(_sum_tokens, db, round_threads(team, thread_id), since)
    except sqlite3.Error:
        logger.debug("team budget usage read failed", exc_info=True)
        return 0


async def budget_status(team: dict[str, Any], thread_id: str) -> dict[str, int] | None:
    """预算用完时返回 ``{"spent", "limit"}``；不限或还没用完时为 None。"""
    limit = int(team.get("budget_tokens") or BUDGET_UNLIMITED)
    if limit <= BUDGET_UNLIMITED:
        return None
    spent = await spent_tokens(team, thread_id)
    return {"spent": spent, "limit": limit} if spent >= limit else None
