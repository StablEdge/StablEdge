from __future__ import annotations

import asyncio
import unittest
from unittest.mock import patch

from app.agent.context.compact import (
    HARNESS_CHECKPOINT_MARKER,
    build_harness_checkpoint_message,
)
from app.agent.context.harness_llm import (
    ROLE_REVIEW,
    harness_conversation_id,
    isolated_harness_llm,
)
from app.agent.harness_protocol import append_tool_evidence, empty_evidence, normalize_todo
from app.agent.nodes import tool_node
from app.agent.nodes.tool_node import _apply_harness_results
from app.llm.proxy.context import (
    current_cache_epoch,
    current_context_meta,
    current_conversation_id,
    current_request_purpose,
)
from app.primitives.messages import HumanMessage, ToolMessage


def _state(status: str = "in_progress") -> dict:
    return {
        "harness": True,
        "plan_id": "plan-1",
        "plan_todos": [{"id": "todo-1", "content": "改文件", "status": status}],
        "execution_todos": {
            "todo-1": [
                {
                    "id": "exec-1",
                    "content": "修改实现",
                    "activeForm": "正在修改实现",
                    "status": "completed",
                }
            ]
        },
        "current_todo_index": 0,
        "review_retry_count": 0,
        "review_feedback": "",
        "tool_results": [],
        "todo_submissions": {},
        "current_evidence_manifest": {
            "schema_version": 1,
            "todo_id": "todo-1",
            "cursor_start": 0,
            "cursor_end": 0,
            "files_changed": [],
            "artifacts_created": [],
            "commands_run": [],
            "tests": [],
            "tool_failures": [],
        },
    }


def _result(name: str, tool_input: dict, output: str = "ok") -> tuple[ToolMessage, dict]:
    result = {
        "tool_call_id": f"call-{name}",
        "tool_name": name,
        "tool_input": tool_input,
        "output": output,
        "success": True,
        "duration_ms": 1,
    }
    return ToolMessage(content=output, tool_call_id=result["tool_call_id"]), result


class ExplicitSubmissionTests(unittest.IsolatedAsyncioTestCase):
    async def test_submission_requires_completed_executor_todos(self) -> None:
        state = _state()
        state["execution_todos"]["todo-1"][0]["status"] = "in_progress"
        rejected, update = await _apply_harness_results(
            state,
            [
                _result(
                    "complete_current_todo",
                    {"summary": "done", "remaining_issues": [], "self_checks": []},
                )
            ],
            {},
        )
        self.assertFalse(rejected[0][1]["success"])
        self.assertNotIn("plan_todos", update)

    async def test_todo_write_updates_current_executor_checklist(self) -> None:
        executed = [
            _result(
                "todo_write",
                {
                    "todos": [
                        {
                            "id": "exec-1",
                            "content": "运行测试",
                            "activeForm": "正在运行测试",
                            "status": "in_progress",
                        }
                    ]
                },
            )
        ]
        with patch.object(tool_node, "dispatch", return_value=None):
            _, update = await _apply_harness_results(_state(), executed, {})
        self.assertEqual(
            update["execution_todos"]["todo-1"][0]["activeForm"],
            "正在运行测试",
        )

    async def test_submission_freezes_evidence_and_awaits_review(self) -> None:
        executed = [
            _result("file_modify", {"path": "src/a.py"}),
            _result(
                "complete_current_todo",
                {"summary": "done", "remaining_issues": [], "self_checks": ["pytest"]},
            ),
        ]
        with patch.object(tool_node, "dispatch", return_value=None):
            _, update = await _apply_harness_results(_state(), executed, {})
        self.assertEqual(update["plan_todos"][0]["status"], "awaiting_review")
        submission = update["todo_submissions"]["todo-1"][0]
        self.assertEqual(submission["evidence"]["files_changed"][0]["path"], "src/a.py")
        self.assertEqual(
            update["current_todo_checkpoint"]["last_submission_id"],
            submission["submission_id"],
        )
        self.assertEqual(update["current_todo_checkpoint"]["modified_files"], ["src/a.py"])
        self.assertEqual(update["current_todo_checkpoint"]["unresolved_issues"], [])

    async def test_submission_rejected_from_pending(self) -> None:
        executed = [
            _result(
                "complete_current_todo",
                {"summary": "done", "remaining_issues": [], "self_checks": []},
            )
        ]
        rejected, update = await _apply_harness_results(_state("pending"), executed, {})
        self.assertNotIn("plan_todos", update)
        self.assertFalse(rejected[0][1]["success"])

    async def test_only_active_statuses_accept_submission(self) -> None:
        for status in ("pending", "awaiting_review", "completed", "completed_unverified"):
            state = _state(status)
            if status == "awaiting_review":
                state["todo_submissions"] = {}
            executed = [
                _result(
                    "complete_current_todo",
                    {"summary": "done", "remaining_issues": [], "self_checks": []},
                )
            ]
            rejected, update = await _apply_harness_results(state, executed, {})
            self.assertNotIn("plan_todos", update, status)
            self.assertFalse(rejected[0][1]["success"], status)

    async def test_replayed_submission_does_not_advance_evidence_cursor(self) -> None:
        state = _state("awaiting_review")
        state["plan_todos"][0]["submission_id"] = "existing"
        state["todo_submissions"] = {"todo-1": [{"submission_id": "existing"}]}
        executed = [
            _result(
                "complete_current_todo",
                {"summary": "done", "remaining_issues": [], "self_checks": []},
            )
        ]
        _, update = await _apply_harness_results(state, executed, {})
        self.assertTrue(update["_skip_tool_result_append"])
        self.assertNotIn("current_evidence_manifest", update)


class MigrationAndRecoveryTests(unittest.TestCase):
    def test_forced_pass_migrates_to_completed_unverified(self) -> None:
        todo = normalize_todo(
            {"id": "legacy", "content": "旧任务", "status": "completed", "forced_pass": True},
            0,
        )
        self.assertEqual(todo["status"], "completed_unverified")

    def test_checkpoint_message_is_deterministic_and_bounded(self) -> None:
        state = _state()
        state["harness_schema_version"] = 2
        state["current_todo_checkpoint"] = {"todo_id": "todo-1", "status": "in_progress"}
        first = build_harness_checkpoint_message(state)
        second = build_harness_checkpoint_message(state)
        self.assertIsNotNone(first)
        self.assertEqual(first.content, second.content)
        self.assertIn(HARNESS_CHECKPOINT_MARKER, first.content)
        self.assertIn("complete_current_todo", first.content)

    def test_evidence_redacts_secrets_and_omits_file_content(self) -> None:
        evidence = append_tool_evidence(
            empty_evidence("todo-1", 0),
            [
                {
                    "tool_call_id": "call-1",
                    "tool_name": "shell_execute",
                    "tool_input": {
                        "command": (
                            "AWS_SECRET_ACCESS_KEY=secret-value curl "
                            "-H 'Authorization: Bearer bearer-value' https://example.test"
                        )
                    },
                    "output": "authorization=secret-value",
                    "success": True,
                    "duration_ms": 1,
                },
                {
                    "tool_call_id": "call-2",
                    "tool_name": "file_create",
                    "tool_input": {"path": "out.txt", "content": "private file body"},
                    "output": "created",
                    "success": True,
                    "duration_ms": 1,
                },
            ],
            cursor_end=2,
        )
        serialized = str(evidence)
        self.assertNotIn("secret-value", serialized)
        self.assertNotIn("bearer-value", serialized)
        self.assertNotIn("private file body", serialized)
        self.assertIn("out.txt", serialized)


class HarnessContextIsolationTests(unittest.TestCase):
    def test_aux_context_is_restored(self) -> None:
        conversation_token = current_conversation_id.set("thread-main")
        epoch_token = current_cache_epoch.set(9)
        meta_token = current_context_meta.set({"main": True})
        purpose_token = current_request_purpose.set("main")
        try:
            conversation_id = harness_conversation_id(
                "thread-main",
                ROLE_REVIEW,
                plan_id="plan-1",
                todo_id="todo-1",
            )
            with isolated_harness_llm(
                conversation_id=conversation_id,
                role=ROLE_REVIEW,
                system_content="review",
                messages=[HumanMessage(content="payload")],
            ):
                self.assertTrue(
                    (current_conversation_id.get() or "").startswith(
                        "thread-main:harness:reviewer:plan-1:todo-1:cache:"
                    )
                )
                self.assertEqual(current_cache_epoch.get(), 1)
                self.assertEqual(current_request_purpose.get(), ROLE_REVIEW)
            self.assertEqual(current_conversation_id.get(), "thread-main")
            self.assertEqual(current_cache_epoch.get(), 9)
            self.assertEqual(current_context_meta.get(), {"main": True})
            self.assertEqual(current_request_purpose.get(), "main")
        finally:
            current_request_purpose.reset(purpose_token)
            current_context_meta.reset(meta_token)
            current_cache_epoch.reset(epoch_token)
            current_conversation_id.reset(conversation_token)

    def test_review_submissions_share_role_base_namespace(self) -> None:
        first = harness_conversation_id(
            "thread-main",
            ROLE_REVIEW,
            plan_id="plan-1",
            todo_id="todo-1",
            submission_id="submission-1",
        )
        second = harness_conversation_id(
            "thread-main",
            ROLE_REVIEW,
            plan_id="plan-1",
            todo_id="todo-1",
            submission_id="submission-2",
        )
        self.assertEqual(first, "thread-main:harness:reviewer:plan-1:todo-1")
        self.assertEqual(first, second)

        isolated: list[str | None] = []
        for payload in ("submission-1", "submission-2"):
            with isolated_harness_llm(
                conversation_id=first,
                role=ROLE_REVIEW,
                system_content="review",
                messages=[HumanMessage(content=payload)],
            ):
                isolated.append(current_conversation_id.get())
        self.assertNotEqual(isolated[0], isolated[1])


class HarnessContextConcurrencyTests(unittest.IsolatedAsyncioTestCase):
    async def test_concurrent_aux_contexts_do_not_leak(self) -> None:
        async def observe(todo_id: str) -> tuple[str | None, str | None]:
            conversation_id = harness_conversation_id(
                "thread",
                ROLE_REVIEW,
                plan_id="plan",
                todo_id=todo_id,
            )
            with isolated_harness_llm(
                conversation_id=conversation_id,
                role=ROLE_REVIEW,
                system_content="review",
                messages=[HumanMessage(content=todo_id)],
            ):
                await asyncio.sleep(0)
                return current_conversation_id.get(), current_request_purpose.get()

        first, second = await asyncio.gather(observe("todo-1"), observe("todo-2"))
        self.assertTrue(first[0].startswith("thread:harness:reviewer:plan:todo-1:cache:"))
        self.assertTrue(second[0].startswith("thread:harness:reviewer:plan:todo-2:cache:"))
        self.assertEqual(first[1], ROLE_REVIEW)
        self.assertEqual(second[1], ROLE_REVIEW)


if __name__ == "__main__":
    unittest.main()
