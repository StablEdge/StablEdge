"""后台压缩结果去向统计（非阻断式上下文压缩设计 §4.6 / P1「白做次数」）。

每个后台压缩任务结束时记一行去向：

- ``applied``：轮内换入；
- ``delivered``：轮后送达，前端已写摘要段并结算；
- ``wasted``：摘要白做（校验不过、被取消、轮末作废、失败、前端结算作废），``reason`` 记原因。

与逐次用量同库（``llm_usage.db``，见 ``usage_log``），独立一张表；写入经 ``db_writer`` 串行后台执行，
失败只记 debug，不影响主流程。``query_compaction_outcomes`` 供 ``GET /compaction-outcomes`` 汇总。
"""

from __future__ import annotations

import logging
import sqlite3
import time
from pathlib import Path
from typing import Any

from app.agent.context.db_writer import run_write
from app.agent.context.usage_log import _usage_db_path

logger = logging.getLogger(__name__)

OUTCOME_APPLIED = "applied"
OUTCOME_DELIVERED = "delivered"
OUTCOME_WASTED = "wasted"
OUTCOMES: tuple[str, ...] = (OUTCOME_APPLIED, OUTCOME_DELIVERED, OUTCOME_WASTED)
#: 轮后结果被前端校验拒收（``settle(discard=true)``）。
REASON_REJECTED = "rejected"
#: 汇总里白做原因细分的键。
WASTED_BY_REASON = "wasted_by_reason"
#: 全局保留行数上限，与逐次用量同一量级的兜底。
MAX_OUTCOME_ROWS = 20_000

_CREATE_TABLE = """
CREATE TABLE IF NOT EXISTS compaction_outcome (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    ts             REAL    NOT NULL,
    thread_id      TEXT    NOT NULL DEFAULT '',
    compaction_id  TEXT    NOT NULL DEFAULT '',
    outcome        TEXT    NOT NULL,
    reason         TEXT    NOT NULL DEFAULT '',
    tokens_before  INTEGER NOT NULL DEFAULT 0
);
"""
_CREATE_INDEX = "CREATE INDEX IF NOT EXISTS idx_compaction_outcome_thread ON compaction_outcome(thread_id, ts)"


def _ensure_schema(conn: sqlite3.Connection) -> None:
    conn.execute(_CREATE_TABLE)
    conn.execute(_CREATE_INDEX)


def record_outcome(
    thread_id: str,
    compaction_id: str,
    outcome: str,
    *,
    reason: str = "",
    tokens_before: int = 0,
) -> None:
    """记一次后台压缩的去向；同时打 INFO 日志，库不可用时日志仍可统计。"""
    logger.info(
        "Background compaction outcome | ns=%s id=%s outcome=%s reason=%s",
        thread_id,
        compaction_id,
        outcome,
        reason,
    )
    db_path = _usage_db_path()
    if db_path is None:
        return
    row = (time.time(), thread_id or "", compaction_id or "", outcome, reason or "", int(tokens_before or 0))
    run_write(lambda: _insert(db_path, row), label="compaction_outcome")


def _insert(db_path: Path, row: tuple[Any, ...]) -> None:
    conn = sqlite3.connect(str(db_path), timeout=2.0)
    try:
        _ensure_schema(conn)
        conn.execute(
            "INSERT INTO compaction_outcome (ts, thread_id, compaction_id, outcome, reason, tokens_before) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            row,
        )
        conn.execute(
            "DELETE FROM compaction_outcome WHERE id NOT IN "
            "(SELECT id FROM compaction_outcome ORDER BY id DESC LIMIT ?)",
            (MAX_OUTCOME_ROWS,),
        )
        conn.commit()
    finally:
        conn.close()


def query_compaction_outcomes(thread_id: str | None = None) -> dict[str, Any]:
    """按去向计数；``thread_id`` 为空时汇总全部会话。``wasted_by_reason`` 细分白做原因。"""
    counts: dict[str, Any] = {outcome: 0 for outcome in OUTCOMES}
    counts[WASTED_BY_REASON] = {}
    db_path = _usage_db_path()
    if db_path is None or not db_path.exists():
        return counts
    where, params = ("WHERE thread_id = ?", (thread_id,)) if thread_id else ("", ())
    conn = sqlite3.connect(str(db_path), timeout=2.0)
    try:
        _ensure_schema(conn)
        rows = conn.execute(
            f"SELECT outcome, reason, COUNT(*) FROM compaction_outcome {where} GROUP BY outcome, reason",
            params,
        ).fetchall()
    finally:
        conn.close()
    for outcome, reason, count in rows:
        counts[outcome] = counts.get(outcome, 0) + int(count)
        if outcome == OUTCOME_WASTED:
            counts[WASTED_BY_REASON][reason] = int(count)
    return counts
