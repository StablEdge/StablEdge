"""Dev LLM 逐轮 SQLite 审计：llm_turn / compaction / llm_retry / subagent_run 四张表
写入独立 ``llm_audit.db``（不碰 user.db，可随时删除）。

四个 ``record_*`` 入口共用 ``_insert_capped`` 封顶插入样板；落库经 ``db_writer`` 串行执行。
"""

from __future__ import annotations

import json
import logging
import sqlite3
import time
from pathlib import Path
from typing import Any

from app.agent.context.audit_base import _audit_dir, _message_to_dict, _redact, audit_enabled
from app.agent.context.db_writer import run_write
from app.primitives.messages import BaseMessage

logger = logging.getLogger(__name__)

# 独立审计库文件名（sidecar 自管，不碰 user.db，可随时删除）。
AUDIT_DB_FILE = "llm_audit.db"
AUDIT_SCHEMA_VERSION = 1
# 审计库最多保留的逐轮记录数（超出按 id 淘汰最旧）。
MAX_AUDIT_ROWS = 500
# 单条 input message 内容截断上限（per-message），单独于落库总量。
MAX_DB_FIELD_CHARS = 8_000


# ---------------------------------------------------------------------------
# 逐轮 SQLite 审计：把每一轮"真实输入（system prompt + 工具清单 + messages）+
# 真实输出（content + tool_calls）"写入独立 llm_audit.db，供人工查库定位
# file_create / shell_execute 之类的工具选择问题。
# ---------------------------------------------------------------------------

_CREATE_AUDIT_TABLE = """
CREATE TABLE IF NOT EXISTS llm_turn (
    id                     INTEGER PRIMARY KEY AUTOINCREMENT,
    ts                     REAL    NOT NULL,
    thread_id              TEXT    NOT NULL DEFAULT '',
    turn                   INTEGER NOT NULL DEFAULT 0,
    model_key              TEXT    NOT NULL DEFAULT '',
    system_prompt          TEXT    NOT NULL DEFAULT '',
    tools_json             TEXT    NOT NULL DEFAULT '[]',
    input_json             TEXT    NOT NULL DEFAULT '[]',
    output_content         TEXT    NOT NULL DEFAULT '',
    output_tool_calls_json TEXT    NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_llm_turn_thread ON llm_turn(thread_id, ts);
"""


def _scrub_db(value: Any) -> str:
    """脱敏 + 按 DB 上限截断（比落盘快照宽，便于查完整工具描述/system prompt）。"""
    s = value if isinstance(value, str) else str(value)
    s = _redact(s)
    if len(s) > MAX_DB_FIELD_CHARS:
        s = s[:MAX_DB_FIELD_CHARS] + f"...[truncated {len(s) - MAX_DB_FIELD_CHARS:,} chars]"
    return s


def _audit_db_path() -> Path | None:
    directory = _audit_dir()
    if directory is None:
        return None
    return directory / AUDIT_DB_FILE


def _insert_capped(create_sql: str, table: str, insert_sql: str, row: tuple) -> None:
    """四类审计表共用落库样板：建表（幂等）→ 插入 → 按 MAX_AUDIT_ROWS 截尾。
    *table* 只接受本模块内表名常量（非用户输入）。路径在调用线程解析，
    落库经 ``db_writer`` 串行执行，异常在那里吞掉。
    """
    db_path = _audit_db_path()
    if db_path is None:
        return
    run_write(
        lambda: _write_capped(db_path, create_sql, table, insert_sql, row),
        label=f"llm audit {table}",
    )


def _write_capped(db_path: Path, create_sql: str, table: str, insert_sql: str, row: tuple) -> None:
    conn = sqlite3.connect(str(db_path), timeout=2.0)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        version_row = conn.execute("SELECT value FROM app_meta WHERE key = 'schema_version'").fetchone()
        version = int(version_row[0]) if version_row else 0
        if version > AUDIT_SCHEMA_VERSION:
            raise RuntimeError(f"llm_audit.db schema {version} is newer than supported {AUDIT_SCHEMA_VERSION}")
        for statement in create_sql.split(";"):
            if statement.strip():
                conn.execute(statement)
        conn.execute(
            "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', ?)",
            (str(AUDIT_SCHEMA_VERSION),),
        )
        conn.execute(insert_sql, row)
        conn.execute(
            f"DELETE FROM {table} WHERE id NOT IN ("  # noqa: S608 — table 为模块内常量
            f"SELECT id FROM {table} ORDER BY id DESC LIMIT ?)",
            (MAX_AUDIT_ROWS,),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _tools_to_payload(tools: list[Any]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for tool in tools or []:
        name = getattr(tool, "name", "") or ""
        description = getattr(tool, "description", "") or ""
        out.append({"name": name, "description": _scrub_db(description)})
    return out


def _tool_calls_to_payload(tool_calls: list[Any] | None) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for tc in tool_calls or []:
        if not isinstance(tc, dict):
            continue
        out.append(
            {
                "name": tc.get("name", ""),
                "args": _scrub_db(json.dumps(tc.get("args", {}), ensure_ascii=False)),
            }
        )
    return out


def record_turn(
    *,
    thread_id: str,
    turn: int,
    model_key: str,
    system_prompt: str,
    tools: list[Any],
    input_messages: list[BaseMessage],
    output_content: Any,
    output_tool_calls: list[Any] | None,
) -> None:
    """把一轮真实 LLM 输入/输出写入独立审计库。

    No-op（不抛异常）除非 dev 审计开关开启且 cache dir 可用。审计绝不能打断
    agent 主循环，所有异常吞掉只 debug 记录。
    """
    if not audit_enabled():
        return

    try:
        row = (
            time.time(),
            thread_id,
            int(turn),
            model_key,
            _scrub_db(system_prompt),
            json.dumps(_tools_to_payload(tools), ensure_ascii=False),
            json.dumps([_message_to_dict(m) for m in input_messages], ensure_ascii=False),
            _scrub_db(output_content if isinstance(output_content, str) else str(output_content)),
            json.dumps(_tool_calls_to_payload(output_tool_calls), ensure_ascii=False),
        )
        _insert_capped(
            _CREATE_AUDIT_TABLE,
            "llm_turn",
            "INSERT INTO llm_turn (ts, thread_id, turn, model_key, system_prompt, "
            "tools_json, input_json, output_content, output_tool_calls_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            row,
        )
        logger.debug("Recorded LLM audit turn (thread=%s turn=%s)", thread_id, turn)
    except Exception:
        logger.debug("Failed to record LLM audit turn", exc_info=True)


# ---------------------------------------------------------------------------
# 压缩审计：每次压缩都落一行——成功记 summary 正文，失败记 failure_reason +
# 诊断字段（tokens / 超大 tool result / 模型），供"压缩为什么失败"复盘。
# ---------------------------------------------------------------------------

_CREATE_COMPACTION_TABLE = """
CREATE TABLE IF NOT EXISTS compaction (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    ts                 REAL    NOT NULL,
    thread_id          TEXT    NOT NULL DEFAULT '',
    model_key          TEXT    NOT NULL DEFAULT '',
    success            INTEGER NOT NULL DEFAULT 0,
    summary_text       TEXT    NOT NULL DEFAULT '',
    failure_reason     TEXT    NOT NULL DEFAULT '',
    messages_compacted INTEGER NOT NULL DEFAULT 0,
    tokens_before      INTEGER NOT NULL DEFAULT 0,
    tokens_after       INTEGER NOT NULL DEFAULT 0,
    diagnostics_json   TEXT    NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_compaction_thread ON compaction(thread_id, ts);
"""


def record_compaction(
    *,
    thread_id: str,
    model_key: str,
    success: bool,
    summary_text: str = "",
    failure_reason: str = "",
    messages_compacted: int = 0,
    tokens_before: int = 0,
    tokens_after: int = 0,
    diagnostics: dict[str, Any] | None = None,
) -> None:
    """把一次压缩结果写入审计库（成功记正文，失败记原因 + 诊断）。

    No-op（不抛异常）除非 dev 审计开关开启且 cache dir 可用。
    """
    if not audit_enabled():
        return

    try:
        row = (
            time.time(),
            thread_id,
            model_key,
            1 if success else 0,
            _scrub_db(summary_text),
            _scrub_db(failure_reason),
            int(messages_compacted),
            int(tokens_before),
            int(tokens_after),
            json.dumps(diagnostics or {}, ensure_ascii=False),
        )
        _insert_capped(
            _CREATE_COMPACTION_TABLE,
            "compaction",
            "INSERT INTO compaction (ts, thread_id, model_key, success, summary_text, "
            "failure_reason, messages_compacted, tokens_before, tokens_after, diagnostics_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            row,
        )
        logger.debug("Recorded compaction audit (thread=%s success=%s)", thread_id, success)
    except Exception:
        logger.debug("Failed to record compaction audit", exc_info=True)


# ---------------------------------------------------------------------------
# LLM 重试审计：守护重试每次收敛（恢复成功 / 重试耗尽）落一行，供"任务为什么
# 中断 / 守护是否生效"复盘（与 compaction 审计同模式）。
# ---------------------------------------------------------------------------

_CREATE_LLM_RETRY_TABLE = """
CREATE TABLE IF NOT EXISTS llm_retry (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ts         REAL    NOT NULL,
    thread_id  TEXT    NOT NULL DEFAULT '',
    source     TEXT    NOT NULL DEFAULT '',
    model_key  TEXT    NOT NULL DEFAULT '',
    retries    INTEGER NOT NULL DEFAULT 0,
    success    INTEGER NOT NULL DEFAULT 0,
    error_type TEXT    NOT NULL DEFAULT '',
    error_text TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_llm_retry_thread ON llm_retry(thread_id, ts);
"""


def record_llm_retry(
    *,
    thread_id: str,
    source: str,
    model_key: str = "",
    retries: int = 0,
    success: bool = False,
    error_type: str = "",
    error_text: str = "",
) -> None:
    """把一次守护重试的收敛结果写入审计库（恢复成功或重试耗尽）。

    No-op（不抛异常）除非 dev 审计开关开启且 cache dir 可用。
    """
    if not audit_enabled():
        return

    try:
        row = (
            time.time(),
            thread_id,
            source,
            model_key,
            int(retries),
            1 if success else 0,
            error_type,
            _scrub_db(error_text),
        )
        _insert_capped(
            _CREATE_LLM_RETRY_TABLE,
            "llm_retry",
            "INSERT INTO llm_retry (ts, thread_id, source, model_key, retries, "
            "success, error_type, error_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            row,
        )
        logger.debug("Recorded llm_retry audit (thread=%s success=%s)", thread_id, success)
    except Exception:
        logger.debug("Failed to record llm_retry audit", exc_info=True)


# 子代理生命周期审计：每次 subagent 委托收敛（成功汇报 / 异常失败）落一行，
# 供"子代理为什么失败 / 跑了几轮"复盘（与 llm_retry 审计同模式）。
_CREATE_SUBAGENT_RUN_TABLE = """
CREATE TABLE IF NOT EXISTS subagent_run (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ts          REAL    NOT NULL,
    thread_id   TEXT    NOT NULL DEFAULT '',
    worker_id   TEXT    NOT NULL DEFAULT '',
    agent_name  TEXT    NOT NULL DEFAULT '',
    iterations  INTEGER NOT NULL DEFAULT 0,
    success     INTEGER NOT NULL DEFAULT 0,
    error_type  TEXT    NOT NULL DEFAULT '',
    error_text  TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_subagent_run_thread ON subagent_run(thread_id, ts);
"""


def record_subagent_run(
    *,
    thread_id: str,
    worker_id: str,
    agent_name: str,
    iterations: int = 0,
    success: bool = False,
    error_type: str = "",
    error_text: str = "",
) -> None:
    """把一次子代理委托的收敛结果写入审计库（thread_id 为父线程）。

    No-op（不抛异常）除非 dev 审计开关开启且 cache dir 可用。
    """
    if not audit_enabled():
        return

    try:
        row = (
            time.time(),
            thread_id,
            worker_id,
            agent_name,
            int(iterations),
            1 if success else 0,
            error_type,
            _scrub_db(error_text),
        )
        _insert_capped(
            _CREATE_SUBAGENT_RUN_TABLE,
            "subagent_run",
            "INSERT INTO subagent_run (ts, thread_id, worker_id, agent_name, "
            "iterations, success, error_type, error_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            row,
        )
        logger.debug("Recorded subagent_run audit (worker=%s success=%s)", worker_id, success)
    except Exception:
        logger.debug("Failed to record subagent_run audit", exc_info=True)
