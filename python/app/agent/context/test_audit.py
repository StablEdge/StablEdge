"""Tests for dev-only LLM payload / compaction audit snapshots."""

from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path

from app.agent.context import audit
from app.agent.context.audit import (
    AUDIT_DB_FILE,
    AUDIT_DIR_NAME,
    AUDIT_ENV_FLAG,
    MAX_AUDIT_ROWS,
    MAX_DB_FIELD_CHARS,
    MAX_FIELD_CHARS,
    STAGE_FINAL_PAYLOAD,
    STAGE_PRE_COMPACT,
    audit_enabled,
    record_compaction,
    record_snapshot,
    record_turn,
)
from app.config import config
from app.primitives.messages import HumanMessage, SystemMessage, ToolMessage


class AuditSnapshotTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._prev_cache = config.cache_dir
        self._prev_flag = os.environ.get(AUDIT_ENV_FLAG)
        config.cache_dir = self._tmp.name

    def tearDown(self) -> None:
        config.cache_dir = self._prev_cache
        if self._prev_flag is None:
            os.environ.pop(AUDIT_ENV_FLAG, None)
        else:
            os.environ[AUDIT_ENV_FLAG] = self._prev_flag
        self._tmp.cleanup()

    def _enable(self) -> None:
        os.environ[AUDIT_ENV_FLAG] = "1"

    def _disable(self) -> None:
        os.environ.pop(AUDIT_ENV_FLAG, None)

    def test_disabled_by_default(self) -> None:
        self._disable()
        self.assertFalse(audit_enabled())
        result = record_snapshot(STAGE_PRE_COMPACT, [HumanMessage(content="hi")], thread_id="t1")
        self.assertIsNone(result)
        self.assertEqual(list(Path(self._tmp.name).rglob("*.json")), [])

    def test_enabled_writes_snapshot(self) -> None:
        self._enable()
        path = record_snapshot(
            STAGE_FINAL_PAYLOAD,
            [HumanMessage(content="hello")],
            thread_id="t-123",
            system_content="you are an agent",
        )
        self.assertIsNotNone(path)
        assert path is not None
        data = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(data["stage"], STAGE_FINAL_PAYLOAD)
        self.assertEqual(data["thread_id"], "t-123")
        self.assertEqual(data["message_count"], 1)
        self.assertEqual(data["system_prompt"], "you are an agent")

    def test_secrets_are_redacted(self) -> None:
        self._enable()
        secret = "Authorization: Bearer abcdef123456token  api_key=supersecretvalue123"
        path = record_snapshot(STAGE_PRE_COMPACT, [HumanMessage(content=secret)], thread_id="t")
        assert path is not None
        text = path.read_text(encoding="utf-8")
        self.assertIn("[REDACTED]", text)
        self.assertNotIn("abcdef123456token", text)
        self.assertNotIn("supersecretvalue123", text)

    def test_jwt_is_redacted(self) -> None:
        self._enable()
        jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N"
        path = record_snapshot(STAGE_PRE_COMPACT, [HumanMessage(content=jwt)], thread_id="t")
        assert path is not None
        text = path.read_text(encoding="utf-8")
        self.assertNotIn(jwt, text)
        self.assertIn("[REDACTED]", text)

    def test_large_field_is_truncated(self) -> None:
        self._enable()
        big = "z" * (MAX_FIELD_CHARS * 3)
        path = record_snapshot(STAGE_PRE_COMPACT, [ToolMessage(content=big, tool_call_id="c1")], thread_id="t")
        assert path is not None
        data = json.loads(path.read_text(encoding="utf-8"))
        content = data["messages"][0]["content"]
        self.assertLess(len(content), len(big))
        self.assertIn("truncated", content)

    def test_unknown_stage_is_ignored(self) -> None:
        self._enable()
        result = record_snapshot("bogus_stage", [SystemMessage(content="x")], thread_id="t")
        self.assertIsNone(result)

    def test_missing_cache_dir_is_noop(self) -> None:
        self._enable()
        config.cache_dir = ""
        result = record_snapshot(STAGE_PRE_COMPACT, [HumanMessage(content="hi")], thread_id="t")
        self.assertIsNone(result)


class _FakeTool:
    def __init__(self, name: str, description: str) -> None:
        self.name = name
        self.description = description


class AuditTurnDbTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._prev_cache = config.cache_dir
        self._prev_flag = os.environ.get(AUDIT_ENV_FLAG)
        config.cache_dir = self._tmp.name

    def tearDown(self) -> None:
        config.cache_dir = self._prev_cache
        if self._prev_flag is None:
            os.environ.pop(AUDIT_ENV_FLAG, None)
        else:
            os.environ[AUDIT_ENV_FLAG] = self._prev_flag
        self._tmp.cleanup()

    def _enable(self) -> None:
        os.environ[AUDIT_ENV_FLAG] = "1"

    def _disable(self) -> None:
        os.environ.pop(AUDIT_ENV_FLAG, None)

    def _db_path(self) -> Path:
        return Path(self._tmp.name) / AUDIT_DIR_NAME / AUDIT_DB_FILE

    def _rows(self) -> list[tuple]:
        conn = sqlite3.connect(str(self._db_path()))
        try:
            cur = conn.execute(
                "SELECT thread_id, turn, model_key, system_prompt, tools_json, "
                "input_json, output_content, output_tool_calls_json FROM llm_turn ORDER BY id"
            )
            return cur.fetchall()
        finally:
            conn.close()

    def test_disabled_by_default_no_db(self) -> None:
        self._disable()
        record_turn(
            thread_id="t1",
            turn=0,
            model_key="gpt",
            system_prompt="sys",
            tools=[_FakeTool("file_create", "create a text file")],
            input_messages=[HumanMessage(content="hi")],
            output_content="ok",
            output_tool_calls=[],
        )
        self.assertFalse(self._db_path().exists())

    def test_newer_schema_fails_closed_without_rewriting_version(self) -> None:
        self._enable()
        path = self._db_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(path)
        conn.execute("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        newer = audit.AUDIT_SCHEMA_VERSION + 1
        conn.execute("INSERT INTO app_meta VALUES ('schema_version', ?)", (str(newer),))
        conn.commit()
        conn.close()

        record_turn(
            thread_id="t1",
            turn=0,
            model_key="gpt",
            system_prompt="sys",
            tools=[],
            input_messages=[],
            output_content="out",
            output_tool_calls=[],
        )
        check = sqlite3.connect(path)
        version = check.execute("SELECT value FROM app_meta WHERE key='schema_version'").fetchone()[0]
        table_exists = check.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='llm_turn'"
        ).fetchone()[0]
        check.close()
        self.assertEqual(version, str(newer))
        self.assertEqual(table_exists, 0)

    def test_enabled_records_input_output(self) -> None:
        self._enable()
        record_turn(
            thread_id="t-abc",
            turn=2,
            model_key="claude",
            system_prompt="you are an agent",
            tools=[
                _FakeTool("file_create", "create a text file at path"),
                _FakeTool("shell_execute", "run a shell command"),
            ],
            input_messages=[HumanMessage(content="make a report")],
            output_content="",
            output_tool_calls=[{"name": "shell_execute", "args": {"command": 'python -c "print(1)"'}}],
        )
        rows = self._rows()
        self.assertEqual(len(rows), 1)
        thread_id, turn, model_key, system_prompt, tools_json, input_json, out_content, out_calls = rows[0]
        self.assertEqual(thread_id, "t-abc")
        self.assertEqual(turn, 2)
        self.assertEqual(model_key, "claude")
        self.assertEqual(system_prompt, "you are an agent")

        tools = json.loads(tools_json)
        names = {t["name"] for t in tools}
        self.assertIn("file_create", names)
        self.assertIn("shell_execute", names)
        # 工具描述全文落库，便于确认 file_create 是否真有下发。
        file_tool = next(t for t in tools if t["name"] == "file_create")
        self.assertIn("create a text file", file_tool["description"])

        msgs = json.loads(input_json)
        self.assertEqual(msgs[0]["type"], "HumanMessage")

        calls = json.loads(out_calls)
        self.assertEqual(calls[0]["name"], "shell_execute")
        self.assertIn("print(1)", calls[0]["args"])

    def test_secret_redacted_in_db(self) -> None:
        self._enable()
        record_turn(
            thread_id="t",
            turn=0,
            model_key="m",
            system_prompt="Authorization: Bearer abcdef123456token",
            tools=[],
            input_messages=[HumanMessage(content="api_key=supersecretvalue123")],
            output_content="ok",
            output_tool_calls=[],
        )
        rows = self._rows()
        _, _, _, system_prompt, _, input_json, _, _ = rows[0]
        self.assertIn("[REDACTED]", system_prompt)
        self.assertNotIn("abcdef123456token", system_prompt)
        self.assertNotIn("supersecretvalue123", input_json)

    def test_system_prompt_truncated(self) -> None:
        self._enable()
        big = "z" * (MAX_DB_FIELD_CHARS * 2)
        record_turn(
            thread_id="t",
            turn=0,
            model_key="m",
            system_prompt=big,
            tools=[],
            input_messages=[],
            output_content="ok",
            output_tool_calls=[],
        )
        rows = self._rows()
        system_prompt = rows[0][3]
        self.assertLess(len(system_prompt), len(big))
        self.assertIn("truncated", system_prompt)

    def test_retention_caps_rows(self) -> None:
        self._enable()
        for i in range(MAX_AUDIT_ROWS + 5):
            record_turn(
                thread_id="t",
                turn=i,
                model_key="m",
                system_prompt="s",
                tools=[],
                input_messages=[],
                output_content="o",
                output_tool_calls=[],
            )
        rows = self._rows()
        self.assertEqual(len(rows), MAX_AUDIT_ROWS)
        # 最旧的应被淘汰，保留的是后写入的高 turn。
        turns = {r[1] for r in rows}
        self.assertNotIn(0, turns)
        self.assertIn(MAX_AUDIT_ROWS + 4, turns)

    def test_missing_cache_dir_is_noop(self) -> None:
        self._enable()
        config.cache_dir = ""
        record_turn(
            thread_id="t",
            turn=0,
            model_key="m",
            system_prompt="s",
            tools=[],
            input_messages=[],
            output_content="o",
            output_tool_calls=[],
        )
        self.assertFalse(self._db_path().exists())


class AuditCompactionDbTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._prev_cache = config.cache_dir
        self._prev_flag = os.environ.get(AUDIT_ENV_FLAG)
        config.cache_dir = self._tmp.name

    def tearDown(self) -> None:
        config.cache_dir = self._prev_cache
        if self._prev_flag is None:
            os.environ.pop(AUDIT_ENV_FLAG, None)
        else:
            os.environ[AUDIT_ENV_FLAG] = self._prev_flag
        self._tmp.cleanup()

    def _db_path(self) -> Path:
        return Path(self._tmp.name) / AUDIT_DIR_NAME / AUDIT_DB_FILE

    def _rows(self) -> list[tuple]:
        conn = sqlite3.connect(str(self._db_path()))
        try:
            cur = conn.execute(
                "SELECT thread_id, model_key, success, summary_text, failure_reason, "
                "messages_compacted, tokens_before, tokens_after, diagnostics_json "
                "FROM compaction ORDER BY id"
            )
            return cur.fetchall()
        finally:
            conn.close()

    def test_disabled_no_db(self) -> None:
        os.environ.pop(AUDIT_ENV_FLAG, None)
        record_compaction(thread_id="t", model_key="m", success=True, summary_text="s")
        self.assertFalse(self._db_path().exists())

    def test_success_records_summary(self) -> None:
        os.environ[AUDIT_ENV_FLAG] = "1"
        record_compaction(
            thread_id="t-1",
            model_key="test-model",
            success=True,
            summary_text="structured handoff summary",
            messages_compacted=52,
            tokens_before=249803,
            tokens_after=4000,
            diagnostics={"attachments": 0, "char_budget": 120000},
        )
        rows = self._rows()
        self.assertEqual(len(rows), 1)
        thread_id, model_key, success, summary_text, failure_reason, mc, tb, ta, diag = rows[0]
        self.assertEqual(thread_id, "t-1")
        self.assertEqual(success, 1)
        self.assertEqual(summary_text, "structured handoff summary")
        self.assertEqual(failure_reason, "")
        self.assertEqual(mc, 52)
        self.assertIn("char_budget", json.loads(diag))

    def test_failure_records_reason_and_diagnostics(self) -> None:
        os.environ[AUDIT_ENV_FLAG] = "1"
        record_compaction(
            thread_id="t-2",
            model_key="deepseek-v4-pro",
            success=False,
            failure_reason="No generations found in stream.",
            messages_compacted=42,
            tokens_before=133343,
            tokens_after=130000,
            diagnostics={"error_type": "RuntimeError", "summary_request_tokens": 133100},
        )
        rows = self._rows()
        thread_id, model_key, success, summary_text, failure_reason, mc, tb, ta, diag = rows[0]
        self.assertEqual(success, 0)
        self.assertEqual(failure_reason, "No generations found in stream.")
        self.assertEqual(summary_text, "")
        d = json.loads(diag)
        self.assertEqual(d["error_type"], "RuntimeError")
        self.assertEqual(d["summary_request_tokens"], 133100)

    def test_secret_redacted(self) -> None:
        os.environ[AUDIT_ENV_FLAG] = "1"
        record_compaction(
            thread_id="t",
            model_key="m",
            success=False,
            failure_reason="auth failed token=supersecretvalue123",
        )
        failure_reason = self._rows()[0][4]
        self.assertIn("[REDACTED]", failure_reason)
        self.assertNotIn("supersecretvalue123", failure_reason)


if __name__ == "__main__":
    unittest.main()
