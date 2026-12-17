from __future__ import annotations

import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.agent.context.harness_store import (
    HARNESS_SCHEMA_VERSION,
    HarnessRevisionConflict,
    _connect,
    load_active,
    mark_lifecycle,
    public_snapshot,
    save_state_cas,
)
from app.agent.harness_protocol import resume_message_text, resume_state_update
from app.agent.nodes.harness import route_entry
from app.config import config


def _state(status: str = "in_progress") -> dict:
    return {
        "harness": True,
        "harness_schema_version": 2,
        "plan_id": "plan-1",
        "plan_todos": [
            {
                "id": "todo-1",
                "content": "implement",
                "status": status,
                "acceptance_criteria": ["works"],
            }
        ],
        "execution_todos": {
            "todo-1": [
                {
                    "id": "exec-1",
                    "content": "implement detail",
                    "activeForm": "implementing detail",
                    "status": "in_progress",
                }
            ]
        },
        "task_brief": "brief",
        "current_todo_index": 0,
        "review_feedback": "",
        "review_retry_count": 0,
        "reviewed_tool_results_count": 3,
        "current_todo_checkpoint": {
            "plan_id": "plan-1",
            "todo_id": "todo-1",
            "status": status,
        },
        "current_evidence_manifest": {
            "todo_id": "todo-1",
            "cursor_start": 0,
            "cursor_end": 3,
        },
        "todo_submissions": {},
        "review_history": {},
        "cache_epoch": 4,
        "structure_fingerprint": "structure",
        "scope_fingerprint": "scope",
    }


class HarnessStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.path_patch = patch.object(config, "user_root", self.tmp.name)
        self.path_patch.start()

    def tearDown(self) -> None:
        self.path_patch.stop()
        self.tmp.cleanup()

    def test_save_load_cas_and_terminal_lifecycle(self) -> None:
        first = save_state_cas(
            _state(),
            thread_id="thread-1",
            expected_revision=0,
        )
        self.assertEqual(first["revision"], 1)
        loaded = load_active("thread-1", "plan-1")
        self.assertEqual(loaded["revision"], 1)
        self.assertEqual(loaded["execution_todos"]["todo-1"][0]["id"], "exec-1")

        with self.assertRaises(HarnessRevisionConflict):
            save_state_cas(
                _state(),
                thread_id="thread-1",
                expected_revision=0,
            )

        terminal = mark_lifecycle(
            thread_id="thread-1",
            plan_id="plan-1",
            lifecycle="abandoned",
            expected_revision=1,
        )
        self.assertEqual(terminal["revision"], 2)
        self.assertIsNone(load_active("thread-1", "plan-1"))
        self.assertFalse(public_snapshot(terminal)["resumable"])
        self.assertTrue((Path(self.tmp.name) / "harness_state.db").exists())

    def test_resume_projection_and_routes_do_not_replan(self) -> None:
        snapshot = save_state_cas(
            _state(),
            thread_id="thread-1",
            expected_revision=0,
        )
        update = resume_state_update(snapshot)
        self.assertTrue(update["harness_resumed"])
        self.assertEqual(update["cache_epoch"], 4)
        self.assertEqual(update["structure_fingerprint"], "structure")
        self.assertEqual(update["scope_fingerprint"], "scope")
        self.assertEqual(route_entry(update), "agent")
        self.assertIn("restored from the backend's authoritative snapshot", resume_message_text(snapshot))

        review_snapshot = save_state_cas(
            _state("awaiting_review"),
            thread_id="thread-2",
            expected_revision=0,
        )
        self.assertEqual(route_entry(resume_state_update(review_snapshot)), "harness_review")

    def test_newer_database_schema_fails_closed(self) -> None:
        path = Path(self.tmp.name) / "harness_state.db"
        conn = sqlite3.connect(path)
        conn.execute("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        conn.execute(
            "INSERT INTO app_meta VALUES ('schema_version', ?)",
            (str(HARNESS_SCHEMA_VERSION + 1),),
        )
        conn.commit()
        conn.close()

        with self.assertRaises(RuntimeError):
            _connect(path)
        check = sqlite3.connect(path)
        version = check.execute("SELECT value FROM app_meta WHERE key='schema_version'").fetchone()[0]
        check.close()
        self.assertEqual(version, str(HARNESS_SCHEMA_VERSION + 1))


if __name__ == "__main__":
    unittest.main()
