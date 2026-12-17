"""`usage_log.record_call_usage` 落库单测。

锁住：逐次 LLM 返回写一行（细分到单次调用）、五字段 + 归一 context_tokens 正确、
空 usage 不写、库路径取自 config.user_root。
"""

from __future__ import annotations

import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from app.agent.context import usage_log
from app.agent.context.usage_log import (
    CALL_KIND_AGENT,
    CALL_KIND_COMPACT,
    CALL_KIND_EXECUTOR,
    CALL_KIND_HARNESS_PLANNER,
    CALL_KIND_HARNESS_REVIEW,
    CALL_KIND_HARNESS_SUMMARY,
    CALL_KIND_PLAN,
    CALL_KIND_VISION,
    query_thread_usage,
    record_call_usage,
)
from app.llm.proxy.context import (
    current_mode_signature,
    current_usage_segment_id,
)


class RecordCallUsageTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = TemporaryDirectory()
        self.root = Path(self._tmp.name)
        from app.config import config

        self._orig_user_root = config.user_root
        self._orig_cache_dir = config.cache_dir
        config.user_root = str(self.root)
        config.cache_dir = ""

    def tearDown(self) -> None:
        from app.config import config

        config.user_root = self._orig_user_root
        config.cache_dir = self._orig_cache_dir
        self._tmp.cleanup()

    def _rows(self) -> list[sqlite3.Row]:
        db = self.root / usage_log.USAGE_DB_FILE
        conn = sqlite3.connect(str(db))
        conn.row_factory = sqlite3.Row
        try:
            return list(conn.execute("SELECT * FROM llm_call_usage ORDER BY id"))
        finally:
            conn.close()

    def test_records_one_row_per_return_with_five_fields(self) -> None:
        usage = {
            "input_tokens": 1000,
            "output_tokens": 200,
            "total_tokens": 1200,
            "cache_read_tokens": 48000,
            "cache_creation_tokens": 500,
            "reasoning_tokens": 30,
        }
        record_call_usage(
            thread_id="thread-x",
            turn=3,
            model_key="claude-sonnet-4-6",
            usage=usage,
            context_window=200_000,
            call_kind=CALL_KIND_AGENT,
        )
        rows = self._rows()
        self.assertEqual(len(rows), 1)
        r = rows[0]
        self.assertEqual(r["thread_id"], "thread-x")
        self.assertEqual(r["turn"], 3)
        self.assertEqual(r["model_key"], "claude-sonnet-4-6")
        self.assertEqual(r["call_kind"], CALL_KIND_AGENT)
        self.assertEqual(r["input_tokens"], 1000)
        self.assertEqual(r["output_tokens"], 200)
        self.assertEqual(r["cache_read_tokens"], 48000)
        self.assertEqual(r["cache_creation_tokens"], 500)
        self.assertEqual(r["reasoning_tokens"], 30)
        self.assertEqual(r["context_window"], 200_000)
        # 未显式给出口径标记且 reasoning <= output 时，按 provider 常见语义推断
        # reasoning 已包含在 output 中，避免重复计数。
        self.assertEqual(r["context_tokens"], 1000 + 48000 + 500 + 200)

    def test_each_call_is_a_separate_row(self) -> None:
        for i in range(3):
            record_call_usage(
                thread_id="t",
                turn=i,
                model_key="m",
                usage={"input_tokens": 10 + i, "output_tokens": 1},
                call_kind=CALL_KIND_COMPACT,
            )
        rows = self._rows()
        self.assertEqual(len(rows), 3)
        self.assertEqual([r["turn"] for r in rows], [0, 1, 2])

    def test_empty_usage_writes_nothing(self) -> None:
        record_call_usage(thread_id="t", turn=0, model_key="m", usage=None)
        record_call_usage(thread_id="t", turn=0, model_key="m", usage={})
        record_call_usage(
            thread_id="t",
            turn=0,
            model_key="m",
            usage={"input_tokens": 0, "output_tokens": 0},
        )
        self.assertFalse((self.root / usage_log.USAGE_DB_FILE).exists())

    def test_no_path_is_noop(self) -> None:
        from app.config import config

        config.user_root = ""
        config.cache_dir = ""
        # 不应抛异常
        record_call_usage(
            thread_id="t",
            turn=0,
            model_key="m",
            usage={"input_tokens": 5, "output_tokens": 1},
        )

    def test_context_segment_and_mode_are_written_for_every_role(self) -> None:
        segment_token = current_usage_segment_id.set("segment-context")
        mode_token = current_mode_signature.set("chat_mode=agent;harness=1")
        try:
            for call_kind in (
                CALL_KIND_AGENT,
                CALL_KIND_EXECUTOR,
                CALL_KIND_HARNESS_PLANNER,
                CALL_KIND_HARNESS_REVIEW,
                CALL_KIND_HARNESS_SUMMARY,
                CALL_KIND_COMPACT,
                CALL_KIND_VISION,
            ):
                record_call_usage(
                    thread_id="roles",
                    turn=0,
                    model_key="m",
                    usage={"input_tokens": 10, "output_tokens": 1},
                    call_kind=call_kind,
                )
        finally:
            current_mode_signature.reset(mode_token)
            current_usage_segment_id.reset(segment_token)

        rows = self._rows()
        self.assertEqual({row["usage_segment_id"] for row in rows}, {"segment-context"})
        self.assertEqual(
            {row["mode_signature"] for row in rows},
            {"chat_mode=agent;harness=1"},
        )

    def test_migrates_old_schema_without_rewriting_history(self) -> None:
        db = self.root / usage_log.USAGE_DB_FILE
        conn = sqlite3.connect(str(db))
        conn.executescript(
            """
            CREATE TABLE llm_call_usage (
                id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL,
                thread_id TEXT NOT NULL DEFAULT '', turn INTEGER NOT NULL DEFAULT 0,
                model_key TEXT NOT NULL DEFAULT '', call_kind TEXT NOT NULL DEFAULT 'agent',
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                total_tokens INTEGER NOT NULL DEFAULT 0,
                cache_read_tokens INTEGER NOT NULL DEFAULT 0,
                cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
                reasoning_tokens INTEGER NOT NULL DEFAULT 0,
                context_tokens INTEGER NOT NULL DEFAULT 0,
                context_window INTEGER NOT NULL DEFAULT 0
            );
            INSERT INTO llm_call_usage (
                ts, thread_id, input_tokens, output_tokens, total_tokens, context_tokens
            ) VALUES (1, 'legacy', 10, 1, 11, 11);
            """
        )
        conn.commit()
        conn.close()

        record_call_usage(
            thread_id="legacy",
            turn=1,
            model_key="m",
            usage={"input_tokens": 20, "output_tokens": 2},
            usage_segment_id="new-segment",
            mode_signature="chat_mode=agent;harness=0",
        )
        rows = self._rows()
        self.assertEqual(len(rows), 2)
        self.assertIsNone(rows[0]["usage_segment_id"])
        self.assertEqual(rows[0]["context_tokens"], 11)
        self.assertEqual(rows[1]["usage_segment_id"], "new-segment")
        conn = sqlite3.connect(str(db))
        try:
            indexes = {row[1] for row in conn.execute("PRAGMA index_list(llm_call_usage)").fetchall()}
        finally:
            conn.close()
        self.assertIn("idx_llm_call_usage_thread_segment", indexes)


class QueryThreadUsageTests(unittest.TestCase):
    """`query_thread_usage` 重建口径：占用取最新 agent 行，累计含 agent+vision。"""

    def setUp(self) -> None:
        self._tmp = TemporaryDirectory()
        self.root = Path(self._tmp.name)
        from app.config import config

        self._orig_user_root = config.user_root
        self._orig_cache_dir = config.cache_dir
        config.user_root = str(self.root)
        config.cache_dir = ""

    def tearDown(self) -> None:
        from app.config import config

        config.user_root = self._orig_user_root
        config.cache_dir = self._orig_cache_dir
        self._tmp.cleanup()

    def test_returns_none_when_no_db(self) -> None:
        self.assertIsNone(query_thread_usage("missing"))

    def test_returns_none_for_empty_thread_id(self) -> None:
        self.assertIsNone(query_thread_usage(""))

    def test_snapshot_takes_latest_agent_row(self) -> None:
        # 两轮 agent：占用读数应取最新一轮（含 context_window / model_key）。
        record_call_usage(
            thread_id="t",
            turn=0,
            model_key="m1",
            usage={"input_tokens": 9000, "output_tokens": 1000},
            context_window=200_000,
            call_kind=CALL_KIND_AGENT,
        )
        record_call_usage(
            thread_id="t",
            turn=1,
            model_key="m2",
            usage={"input_tokens": 12000, "output_tokens": 1000},
            context_window=200_000,
            call_kind=CALL_KIND_AGENT,
        )
        data = query_thread_usage("t")
        assert data is not None
        self.assertEqual(data["context_tokens"], 13000)
        self.assertEqual(data["context_window"], 200_000)
        self.assertEqual(data["model_key"], "m2")
        # 累计 = 两轮 agent 之和。
        self.assertEqual(data["cumulative_tokens"], 10000 + 13000)

    def test_cumulative_includes_vision_but_snapshot_ignores_it(self) -> None:
        record_call_usage(
            thread_id="t",
            turn=0,
            model_key="m",
            usage={"input_tokens": 5000, "output_tokens": 1000},
            context_window=200_000,
            call_kind=CALL_KIND_AGENT,
        )
        record_call_usage(
            thread_id="t",
            turn=0,
            model_key="vision",
            usage={"input_tokens": 2000, "output_tokens": 300},
            call_kind=CALL_KIND_VISION,
        )
        data = query_thread_usage("t")
        assert data is not None
        # 占用快照只看 agent 行：6000，不被 vision 污染。
        self.assertEqual(data["context_tokens"], 6000)
        self.assertEqual(data["model_key"], "m")
        # 累计含 vision：6000 + 2300。
        self.assertEqual(data["cumulative_tokens"], 6000 + 2300)

    def test_compact_included_in_cumulative_and_role_but_not_snapshot(self) -> None:
        record_call_usage(
            thread_id="t",
            turn=0,
            model_key="m",
            usage={"input_tokens": 4000, "output_tokens": 500},
            context_window=200_000,
            call_kind=CALL_KIND_AGENT,
        )
        record_call_usage(
            thread_id="t",
            turn=1,
            model_key="m",
            usage={"input_tokens": 8000, "output_tokens": 700},
            context_window=200_000,
            call_kind=CALL_KIND_COMPACT,
        )
        data = query_thread_usage("t")
        assert data is not None
        # compact 计入付费累计和角色分账，但不作为 Executor 占用快照。
        self.assertEqual(data["context_tokens"], 4500)
        self.assertEqual(data["cumulative_tokens"], 4500 + 8700)
        self.assertEqual(data["role_usage"][CALL_KIND_COMPACT]["context_tokens"], 8700)

    def test_plan_is_current_snapshot_and_segment_role(self) -> None:
        record_call_usage(
            thread_id="t",
            turn=0,
            model_key="planner",
            usage={"input_tokens": 2500, "output_tokens": 300},
            context_window=128_000,
            call_kind=CALL_KIND_PLAN,
            usage_segment_id="segment-plan",
            mode_signature="plan",
        )

        data = query_thread_usage("t", usage_segment_id="segment-plan")
        assert data is not None
        self.assertEqual(data["context_tokens"], 2800)
        self.assertEqual(data["context_window"], 128_000)
        self.assertEqual(data["model_key"], "planner")
        self.assertEqual(data["mode_signature"], "plan")
        self.assertEqual(data["role_usage"][CALL_KIND_PLAN]["cumulative_tokens"], 2800)

    def test_vision_only_thread_has_zero_snapshot_but_cumulative(self) -> None:
        record_call_usage(
            thread_id="t",
            turn=0,
            model_key="vision",
            usage={"input_tokens": 1500, "output_tokens": 200},
            call_kind=CALL_KIND_VISION,
        )
        data = query_thread_usage("t")
        assert data is not None
        self.assertEqual(data["context_tokens"], 0)
        self.assertEqual(data["context_window"], 0)
        self.assertEqual(data["model_key"], "")
        self.assertEqual(data["cumulative_tokens"], 1700)

    def test_other_threads_isolated(self) -> None:
        record_call_usage(
            thread_id="a",
            turn=0,
            model_key="m",
            usage={"input_tokens": 1000, "output_tokens": 100},
            context_window=200_000,
            call_kind=CALL_KIND_AGENT,
        )
        self.assertIsNone(query_thread_usage("b"))

    def test_returns_lifetime_and_selected_current_segment(self) -> None:
        record_call_usage(
            thread_id="t",
            turn=0,
            model_key="legacy",
            usage={"input_tokens": 100, "output_tokens": 1},
        )
        record_call_usage(
            thread_id="t",
            turn=1,
            model_key="lite",
            usage={"input_tokens": 200, "output_tokens": 2},
            usage_segment_id="segment-lite",
            mode_signature="agent:lite",
        )
        record_call_usage(
            thread_id="t",
            turn=2,
            model_key="complex",
            usage={"input_tokens": 300, "output_tokens": 3},
            usage_segment_id="segment-complex",
            mode_signature="agent:complex",
        )

        data = query_thread_usage("t", usage_segment_id="segment-lite")
        assert data is not None
        self.assertEqual(data["usage_segment_id"], "segment-lite")
        self.assertEqual(data["cumulative_tokens"], 202)
        self.assertEqual(data["current_segment"]["cumulative_tokens"], 202)
        self.assertEqual(data["lifetime"]["cumulative_tokens"], 101 + 202 + 303)

        legacy = query_thread_usage("t", usage_segment_id="legacy")
        assert legacy is not None
        self.assertEqual(legacy["usage_segment_id"], "legacy")
        self.assertEqual(legacy["cumulative_tokens"], 101)

    def test_persisted_host_segment_wins_over_late_old_stream(self) -> None:
        host_db = self.root / "user.db"
        conn = sqlite3.connect(str(host_db))
        conn.executescript(
            """
            CREATE TABLE thread (
                id TEXT PRIMARY KEY,
                usage_segment_id TEXT,
                mode_signature TEXT
            );
            INSERT INTO thread VALUES ('t', 'segment-new', 'chat_mode=agent;harness=1');
            """
        )
        conn.commit()
        conn.close()
        record_call_usage(
            thread_id="t",
            turn=1,
            model_key="new",
            usage={"input_tokens": 300, "output_tokens": 3},
            usage_segment_id="segment-new",
        )
        # 旧流迟到：写入顺序更新，但携带旧段，不能夺回 current_segment。
        record_call_usage(
            thread_id="t",
            turn=0,
            model_key="old",
            usage={"input_tokens": 200, "output_tokens": 2},
            usage_segment_id="segment-old",
        )

        data = query_thread_usage("t")
        assert data is not None
        self.assertEqual(data["usage_segment_id"], "segment-new")
        self.assertEqual(data["cumulative_tokens"], 303)
        self.assertEqual(data["lifetime"]["cumulative_tokens"], 303 + 202)

    def test_newer_schema_fails_closed_without_rewriting_version(self) -> None:
        db = self.root / usage_log.USAGE_DB_FILE
        conn = sqlite3.connect(str(db))
        conn.execute("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        conn.execute(
            "INSERT INTO app_meta VALUES ('schema_version', ?)",
            (str(usage_log.USAGE_SCHEMA_VERSION + 1),),
        )
        conn.commit()
        with self.assertRaises(RuntimeError):
            usage_log._ensure_usage_schema(conn)
        version = conn.execute("SELECT value FROM app_meta WHERE key='schema_version'").fetchone()[0]
        self.assertEqual(version, str(usage_log.USAGE_SCHEMA_VERSION + 1))
        conn.close()


if __name__ == "__main__":
    unittest.main()
