"""逐次 LLM 返回的真实 token 用量落库（per-call usage log）。

与 `audit.py`（dev-only、受 ``AGENT_LLM_AUDIT`` 开关、可随时删除）不同，本模块是
**产品级用量对照组**：每一次 LLM 返回（agent 主调用 / compact 压缩调用各算一次）
写一行，细分到单次调用，而**不是**整轮对话汇总。用途：

- 给用量环 / autocompact 的 context_tokens 提供可审计的真相源；
- 排查“token 忽大忽小”这类问题时有逐次返回的对照数据，不靠估算推断。

落库约定（对齐 sidecar 既有 SQLite 写法，见 `audit_db.py`）：

- 库文件：``{user_root}/llm_usage.db``（每用户持久化数据目录；缺省回退到
  ``{cache_dir}``）。**不写 Rust 拥有的 user.db**，自管独立库，可单独删除。
- 同步 ``sqlite3``，每次写入 connect→建表→INSERT→淘汰→commit→close；
  事件循环内经 ``db_writer`` 串行后台执行，不阻塞流式响应；
- 失败只 ``logger.debug`` 吞掉，绝不打断 agent 主循环；
- 始终开启（路径可用即写），不绑 dev 审计开关——这是对照组，必须可靠。
- 仅记录**有真实 usage** 的返回；provider 没回 usage 的返回不写（避免污染对照组）。
"""

from __future__ import annotations

import logging
import sqlite3
import time
from pathlib import Path
from typing import Any

from app.agent.context.db_writer import run_write
from app.agent.context.tokens import context_tokens_from_usage
from app.llm.proxy.context import current_mode_signature, current_usage_segment_id

logger = logging.getLogger(__name__)

USAGE_DB_FILE = "llm_usage.db"
USAGE_SCHEMA_VERSION = 1
# 全局保留行数上限，防止超长使用无界增长；细分到每次返回，给足额度。
MAX_USAGE_ROWS = 50_000

CALL_KIND_AGENT = "agent"
CALL_KIND_EXECUTOR = "agent/executor"
CALL_KIND_PLAN = "plan"
CALL_KIND_COMPACT = "compact"
CALL_KIND_HARNESS_PLANNER = "harness_planner"
CALL_KIND_HARNESS_REVIEW = "harness_review"
CALL_KIND_HARNESS_SUMMARY = "harness_summary"
# 工具内部发起的 vision 调用（analyze_image / analyze_images / pdf vision），
# 走 DAB /llm/chat 非流式，与 agent 主循环调用分开审计。
CALL_KIND_VISION = "vision_tool"
LEGACY_USAGE_SEGMENT_ID = "legacy"

_BILLABLE_KINDS = (
    CALL_KIND_AGENT,
    CALL_KIND_EXECUTOR,
    CALL_KIND_PLAN,
    CALL_KIND_VISION,
    CALL_KIND_COMPACT,
    CALL_KIND_HARNESS_PLANNER,
    CALL_KIND_HARNESS_REVIEW,
    CALL_KIND_HARNESS_SUMMARY,
)
_ROLE_KINDS = (
    CALL_KIND_EXECUTOR,
    CALL_KIND_PLAN,
    CALL_KIND_HARNESS_PLANNER,
    CALL_KIND_HARNESS_REVIEW,
    CALL_KIND_HARNESS_SUMMARY,
    CALL_KIND_COMPACT,
)

_CREATE_USAGE_TABLE = """
CREATE TABLE IF NOT EXISTS llm_call_usage (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    ts                    REAL    NOT NULL,
    thread_id             TEXT    NOT NULL DEFAULT '',
    turn                  INTEGER NOT NULL DEFAULT 0,
    model_key             TEXT    NOT NULL DEFAULT '',
    call_kind             TEXT    NOT NULL DEFAULT 'agent',
    input_tokens          INTEGER NOT NULL DEFAULT 0,
    output_tokens         INTEGER NOT NULL DEFAULT 0,
    total_tokens          INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens     INTEGER NOT NULL DEFAULT 0,
    cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens      INTEGER NOT NULL DEFAULT 0,
    context_tokens        INTEGER NOT NULL DEFAULT 0,
    context_window        INTEGER NOT NULL DEFAULT 0,
    usage_segment_id      TEXT,
    mode_signature        TEXT
);
"""


def _ensure_usage_schema(conn: sqlite3.Connection) -> None:
    """幂等迁移旧 llm_usage.db；只加列/索引，绝不改写历史计费行。"""
    conn.execute("BEGIN IMMEDIATE")
    try:
        conn.execute("CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        row = conn.execute("SELECT value FROM app_meta WHERE key = 'schema_version'").fetchone()
        version = int(row[0]) if row else 0
        if version > USAGE_SCHEMA_VERSION:
            raise RuntimeError(f"llm_usage.db schema {version} is newer than supported {USAGE_SCHEMA_VERSION}")
        conn.execute(_CREATE_USAGE_TABLE)
        columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(llm_call_usage)")}
        if "usage_segment_id" not in columns:
            _add_usage_column(conn, "usage_segment_id")
        if "mode_signature" not in columns:
            _add_usage_column(conn, "mode_signature")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_llm_call_usage_thread ON llm_call_usage(thread_id, ts)")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_llm_call_usage_thread_segment "
            "ON llm_call_usage(thread_id, usage_segment_id, id)"
        )
        conn.execute(
            "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', ?)",
            (str(USAGE_SCHEMA_VERSION),),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def _add_usage_column(conn: sqlite3.Connection, column: str) -> None:
    try:
        conn.execute(f"ALTER TABLE llm_call_usage ADD COLUMN {column} TEXT")
    except sqlite3.OperationalError as exc:
        # 两条并发首写都观察到旧 schema 时，后执行者可能遇到重复列；前一条
        # 已完成迁移，这种竞争是成功而非丢单理由。
        if "duplicate column name" not in str(exc).lower():
            raise


def _usage_db_path() -> Path | None:
    """解析 per-call 用量库路径：优先 user_root（持久），回退 cache_dir。"""
    from app.config import config

    base = config.user_root or config.cache_dir
    if not base:
        return None
    try:
        directory = Path(base).expanduser()
        directory.mkdir(parents=True, exist_ok=True)
        return directory / USAGE_DB_FILE
    except OSError:
        logger.debug("Could not resolve usage db dir under %s", base, exc_info=True)
        return None


def _persisted_thread_segment(thread_id: str) -> str | None:
    """读取 Host 的 thread 当前段；不可用时由调用方回退用量库最新分段。"""
    from app.config import config

    if not config.user_root:
        return None
    db_path = Path(config.user_root).expanduser() / "user.db"
    if not db_path.exists():
        return None
    try:
        conn = sqlite3.connect(str(db_path), timeout=0.5)
        try:
            row = conn.execute(
                "SELECT usage_segment_id FROM thread WHERE id = ?",
                (thread_id,),
            ).fetchone()
        finally:
            conn.close()
        return str(row[0]).strip() if row and row[0] else None
    except Exception:
        logger.debug("Failed to read persisted thread usage segment", exc_info=True)
        return None


def record_call_usage(
    *,
    thread_id: str,
    turn: int,
    model_key: str,
    usage: dict[str, Any] | None,
    context_window: int = 0,
    call_kind: str = CALL_KIND_AGENT,
    usage_segment_id: str | None = None,
    mode_signature: str | None = None,
) -> None:
    """记录一次 LLM 返回的真实 token 用量（细分到单次调用）。

    *usage* 为 :func:`app.agent.services.tool_call_utils.extract_usage` 的规范形状
    （``input_tokens`` / ``output_tokens`` / ``total_tokens`` +
    ``cache_read_tokens`` / ``cache_creation_tokens`` / ``reasoning_tokens``）。
    为空（provider 未回真实 usage）时直接跳过，不写空行。
    """
    if not isinstance(usage, dict) or not usage:
        return

    input_tokens = int(usage.get("input_tokens", 0) or 0)
    output_tokens = int(usage.get("output_tokens", 0) or 0)
    cache_read = int(usage.get("cache_read_tokens", 0) or 0)
    cache_creation = int(usage.get("cache_creation_tokens", 0) or 0)
    reasoning = int(usage.get("reasoning_tokens", 0) or 0)
    # 全 0 视为无有效返回，不污染对照组。
    if not any((input_tokens, output_tokens, cache_read, cache_creation, reasoning)):
        return

    total_tokens = int(usage.get("total_tokens", 0) or 0) or (input_tokens + output_tokens)
    context_tokens = context_tokens_from_usage(usage)
    segment_id = usage_segment_id
    if segment_id is None:
        segment_id = current_usage_segment_id.get()
    segment_id = str(segment_id).strip() if segment_id else None
    signature = mode_signature
    if signature is None:
        signature = current_mode_signature.get()
    signature = str(signature).strip() if signature else None

    db_path = _usage_db_path()
    if db_path is None:
        return

    row = (
        time.time(),
        thread_id or "",
        int(turn),
        model_key or "",
        call_kind or CALL_KIND_AGENT,
        input_tokens,
        output_tokens,
        total_tokens,
        cache_read,
        cache_creation,
        reasoning,
        context_tokens,
        int(context_window or 0),
        segment_id,
        signature,
    )

    run_write(lambda: _insert_usage_row(db_path, row), label="llm_call_usage")


def _insert_usage_row(db_path: Path, row: tuple) -> None:
    conn = sqlite3.connect(str(db_path), timeout=2.0)
    try:
        _ensure_usage_schema(conn)
        conn.execute(
            "INSERT INTO llm_call_usage ("
            "ts, thread_id, turn, model_key, call_kind, "
            "input_tokens, output_tokens, total_tokens, "
            "cache_read_tokens, cache_creation_tokens, reasoning_tokens, "
            "context_tokens, context_window, usage_segment_id, mode_signature"
            ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            row,
        )
        conn.execute(
            "DELETE FROM llm_call_usage WHERE id NOT IN (SELECT id FROM llm_call_usage ORDER BY id DESC LIMIT ?)",
            (MAX_USAGE_ROWS,),
        )
        conn.commit()
    finally:
        conn.close()


def _usage_filter(
    thread_id: str,
    usage_segment_id: str | None | object,
) -> tuple[str, tuple[Any, ...]]:
    if usage_segment_id is _LIFETIME:
        return "thread_id = ?", (thread_id,)
    if usage_segment_id is None:
        return (
            "thread_id = ? AND (usage_segment_id IS NULL OR usage_segment_id = '')",
            (thread_id,),
        )
    return "thread_id = ? AND usage_segment_id = ?", (thread_id, usage_segment_id)


_LIFETIME = object()


def _query_usage_scope(
    conn: sqlite3.Connection,
    thread_id: str,
    usage_segment_id: str | None | object,
) -> dict[str, Any]:
    where, params = _usage_filter(thread_id, usage_segment_id)
    kind_placeholders = ",".join("?" for _ in _BILLABLE_KINDS)
    snap = conn.execute(
        "SELECT context_tokens, context_window, model_key, mode_signature "
        f"FROM llm_call_usage WHERE {where} AND call_kind IN (?, ?, ?) "
        "ORDER BY id DESC LIMIT 1",
        (*params, CALL_KIND_AGENT, CALL_KIND_EXECUTOR, CALL_KIND_PLAN),
    ).fetchone()
    cumulative_row = conn.execute(
        "SELECT COALESCE(SUM(context_tokens), 0) FROM llm_call_usage "
        f"WHERE {where} AND call_kind IN ({kind_placeholders})",
        (*params, *_BILLABLE_KINDS),
    ).fetchone()
    role_placeholders = ",".join("?" for _ in _ROLE_KINDS)
    role_rows = conn.execute(
        "WITH filtered AS ("
        " SELECT id, call_kind, context_tokens, model_key FROM llm_call_usage "
        f" WHERE {where} AND call_kind IN ({role_placeholders})"
        ") "
        "SELECT f.call_kind, SUM(f.context_tokens), "
        " (SELECT latest.context_tokens FROM filtered latest "
        "  WHERE latest.call_kind = f.call_kind ORDER BY latest.id DESC LIMIT 1), "
        " (SELECT latest.model_key FROM filtered latest "
        "  WHERE latest.call_kind = f.call_kind ORDER BY latest.id DESC LIMIT 1) "
        "FROM filtered f GROUP BY f.call_kind",
        (*params, *_ROLE_KINDS),
    ).fetchall()
    latest_meta = conn.execute(
        f"SELECT mode_signature FROM llm_call_usage WHERE {where} ORDER BY id DESC LIMIT 1",
        params,
    ).fetchone()

    role_usage = {
        str(role): {
            "context_tokens": int(latest_context_tokens or 0),
            "cumulative_tokens": int(cumulative_tokens or 0),
            "model_key": str(model_key or ""),
        }
        for role, cumulative_tokens, latest_context_tokens, model_key in role_rows
    }
    return {
        "context_tokens": int(snap[0] or 0) if snap else 0,
        "context_window": int(snap[1] or 0) if snap else 0,
        "model_key": str(snap[2] or "") if snap else "",
        "cumulative_tokens": int(cumulative_row[0] or 0) if cumulative_row else 0,
        "role_usage": role_usage,
        "mode_signature": str((snap[3] if snap else None) or (latest_meta[0] if latest_meta else "") or ""),
    }


def query_thread_usage(
    thread_id: str,
    usage_segment_id: str | None = None,
) -> dict[str, Any] | None:
    """从 `llm_call_usage` 重建某 thread 的用量环数据（重开桌面端后回填）。

    用量环前端态只在内存、不落盘；本函数让它从持久对照表恢复，口径与实时
    SSE 完全一致：

    - ``context_tokens`` / ``context_window`` / ``model_key``：取最新一条
      主对话调用行（agent / executor / 独立 Plan；compaction 后的下一次主调用
      已记录压缩后的真实占用，辅助 Harness / vision 不覆盖当前窗口）。
    - ``cumulative_tokens``：所有用户付费 LLM 调用的 ``context_tokens`` 求和，
      包含 Executor、Harness 辅助角色、compact 与 vision。

    无任何记录（新会话 / 库不可用）返回 None，前端按空环处理。
    """
    if not thread_id:
        return None
    db_path = _usage_db_path()
    if db_path is None or not db_path.exists():
        return None
    try:
        conn = sqlite3.connect(str(db_path), timeout=2.0)
        try:
            _ensure_usage_schema(conn)
            lifetime = _query_usage_scope(conn, thread_id, _LIFETIME)
            requested_segment = (usage_segment_id or "").strip() or None
            if requested_segment == LEGACY_USAGE_SEGMENT_ID:
                selected_segment = None
            elif requested_segment is not None:
                selected_segment = requested_segment
            else:
                selected_segment = _persisted_thread_segment(thread_id)
                if selected_segment is None:
                    latest_segment = conn.execute(
                        "SELECT usage_segment_id FROM llm_call_usage "
                        "WHERE thread_id = ? AND usage_segment_id IS NOT NULL "
                        "AND usage_segment_id != '' ORDER BY id DESC LIMIT 1",
                        (thread_id,),
                    ).fetchone()
                    selected_segment = str(latest_segment[0]) if latest_segment else None
            current_segment = _query_usage_scope(conn, thread_id, selected_segment)
        finally:
            conn.close()
    except Exception:
        logger.debug("Failed to query llm_call_usage for thread", exc_info=True)
        return None

    if lifetime["context_tokens"] <= 0 and lifetime["cumulative_tokens"] <= 0:
        return None

    current_segment["usage_segment_id"] = selected_segment or LEGACY_USAGE_SEGMENT_ID
    return {
        # 旧客户端继续读取顶层字段；语义升级为“当前分段”，避免重启后把旧模式
        # 累计重新灌回用量环。
        **current_segment,
        "lifetime": lifetime,
        "current_segment": current_segment,
    }


__all__ = [
    "CALL_KIND_AGENT",
    "CALL_KIND_EXECUTOR",
    "CALL_KIND_PLAN",
    "CALL_KIND_COMPACT",
    "CALL_KIND_HARNESS_PLANNER",
    "CALL_KIND_HARNESS_REVIEW",
    "CALL_KIND_HARNESS_SUMMARY",
    "CALL_KIND_VISION",
    "LEGACY_USAGE_SEGMENT_ID",
    "query_thread_usage",
    "record_call_usage",
]
