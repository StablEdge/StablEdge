"""Independent L2 Reviewer for Agent Complex todo submissions."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Optional

from app.agent.constants import (
    CUSTOM_EVENT_TODO_STATUS,
    HARNESS_AUX_LLM_TIMEOUT_SECONDS,
    HARNESS_AUX_RETRY_BACKOFF_SECONDS,
    HARNESS_STATE_SCHEMA_VERSION,
    MAX_REVIEW_RETRIES,
    RETRY_SOURCE_HARNESS,
    REVIEW_DEGRADED_RETRY_EXHAUSTED,
    REVIEW_DEGRADED_REVIEWER_ERROR,
    REVIEW_DEGRADED_UNPARSEABLE,
    REVIEW_VERDICT_FAIL,
    REVIEW_VERDICT_PASS,
    TODO_STATUS_AWAITING_REVIEW,
    TODO_STATUS_COMPLETED,
    TODO_STATUS_COMPLETED_UNVERIFIED,
    TODO_STATUS_IN_PROGRESS,
    TODO_STATUS_REVISION_REQUIRED,
)
from app.agent.context.harness_llm import (
    ROLE_REVIEW,
    harness_conversation_id,
    isolated_harness_llm,
)
from app.agent.context.project_instructions import project_instructions_block
from app.agent.harness_protocol import build_checkpoint, empty_evidence
from app.agent.llm_retry import ainvoke_with_retry
from app.agent.model_slots import SLOT_CRITIC, slot_model_or_agent
from app.agent.nodes.harness import (
    dispatch_harness_event,
    dispatch_harness_usage,
    persist_harness_update,
    thread_id_from_config,
    todo_pointer_message,
)
from app.agent.nodes.system_message import FOOT_HARNESS, system_message
from app.agent.orchestrator import _invoke_json_model
from app.agent.prompts.harness_messages import review_failed_text
from app.agent.prompts.harness_nodes import HARNESS_REVIEW_SYSTEM_PROMPT, build_review_user_prompt
from app.agent.services.tool_call_utils import extract_usage
from app.agent.state import AgentState
from app.llm.engine import LLMEngine
from app.primitives.config import RunnableConfig
from app.primitives.messages import AIMessage, HumanMessage

logger = logging.getLogger(__name__)


async def _judge(
    engine: LLMEngine,
    state: AgentState,
    todo: dict[str, Any],
    submission: dict[str, Any],
    config: RunnableConfig | None = None,
) -> tuple[str | None, str, str, str]:
    """Return verdict/reason/feedback/degraded_reason without fail-open."""
    model_id = slot_model_or_agent(state.get("model_config", {}), SLOT_CRITIC)
    user_prompt = build_review_user_prompt(
        todo,
        json.dumps(submission, ensure_ascii=False, separators=(",", ":")),
        json.dumps(submission.get("evidence") or {}, ensure_ascii=False, separators=(",", ":")),
    )
    todo_id = str(todo.get("id") or "")
    review_history = state.get("review_history", {}).get(todo_id, [])
    submissions = {
        str(item.get("submission_id") or ""): item for item in state.get("todo_submissions", {}).get(todo_id, [])
    }
    review_messages = []
    for item in review_history:
        previous_submission = submissions.get(str(item.get("submission_id") or ""))
        if not previous_submission:
            continue
        review_messages.extend(
            [
                HumanMessage(
                    content=build_review_user_prompt(
                        todo,
                        json.dumps(
                            previous_submission,
                            ensure_ascii=False,
                            separators=(",", ":"),
                        ),
                        json.dumps(
                            previous_submission.get("evidence") or {},
                            ensure_ascii=False,
                            separators=(",", ":"),
                        ),
                    )
                ),
                AIMessage(
                    content=json.dumps(
                        {
                            "verdict": item.get("verdict"),
                            "reason": item.get("reason"),
                            "feedback": item.get("feedback"),
                        },
                        ensure_ascii=False,
                        separators=(",", ":"),
                    )
                ),
            ]
        )
    review_messages.append(HumanMessage(content=user_prompt))
    review_system_prompt = (
        f"{HARNESS_REVIEW_SYSTEM_PROMPT}{project_instructions_block(state.get('project_agent_instructions'))}"
    )
    try:
        async with asyncio.timeout(HARNESS_AUX_LLM_TIMEOUT_SECONDS):
            thread_id = thread_id_from_config(config)
            with isolated_harness_llm(
                conversation_id=harness_conversation_id(
                    thread_id,
                    ROLE_REVIEW,
                    plan_id=str(state.get("plan_id") or ""),
                    todo_id=str(todo.get("id") or ""),
                    submission_id=str(submission.get("submission_id") or ""),
                ),
                role=ROLE_REVIEW,
                system_content=review_system_prompt,
                messages=review_messages,
                model_key=model_id,
                project_instructions_fingerprint=str(state.get("project_agent_instructions_fingerprint") or ""),
            ):
                response, parsed = await ainvoke_with_retry(
                    lambda: _invoke_json_model(
                        engine,
                        model_id,
                        review_system_prompt,
                        review_messages,
                    ),
                    source=RETRY_SOURCE_HARNESS,
                    config=config,
                    thread_id=thread_id,
                    model_key=model_id,
                    backoff=HARNESS_AUX_RETRY_BACKOFF_SECONDS,
                )
            await dispatch_harness_usage(
                engine=engine,
                model_id=model_id,
                usage=extract_usage(response),
                role=ROLE_REVIEW,
                config=config,
            )
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception("Harness Reviewer failed; marking todo completed_unverified")
        return None, "Reviewer 调用失败，结果未经独立验收", "", REVIEW_DEGRADED_REVIEWER_ERROR

    verdict = str((parsed or {}).get("verdict", "")).strip().lower() if isinstance(parsed, dict) else ""
    if verdict not in (REVIEW_VERDICT_PASS, REVIEW_VERDICT_FAIL):
        return None, "Reviewer 输出无法解析，结果未经独立验收", "", REVIEW_DEGRADED_UNPARSEABLE
    reason = str(parsed.get("reason", "")).strip()
    feedback = str(parsed.get("feedback", "")).strip()
    return verdict, reason, feedback, ""


def _latest_submission(state: AgentState, todo_id: str) -> dict[str, Any] | None:
    items = state.get("todo_submissions", {}).get(todo_id, [])
    return dict(items[-1]) if items else None


def _append_review_history(
    state: AgentState,
    todo_id: str,
    record: dict[str, Any],
) -> dict[str, list[dict[str, Any]]]:
    history = {key: list(value) for key, value in state.get("review_history", {}).items()}
    history.setdefault(todo_id, []).append(record)
    return history


def make_review_node(engine: LLMEngine):
    """Create a Reviewer node reachable only from an accepted explicit submission."""

    async def review_node(
        state: AgentState,
        config: Optional[RunnableConfig] = None,  # noqa: UP045
    ) -> dict[str, Any]:
        plan_todos = [dict(todo) for todo in (state.get("plan_todos") or [])]
        index = int(state.get("current_todo_index", 0))
        if index < 0 or index >= len(plan_todos):
            return {}
        todo = plan_todos[index]
        todo_id = str(todo.get("id") or "")
        todo_submissions = {key: list(value) for key, value in state.get("todo_submissions", {}).items()}
        if todo.get("status") != TODO_STATUS_AWAITING_REVIEW:
            logger.warning("Reviewer rejected illegal status %s for todo %s", todo.get("status"), todo_id)
            return {}
        submission = _latest_submission(state, todo_id)
        if not submission or submission.get("submission_id") != todo.get("submission_id"):
            logger.error("Reviewer missing frozen submission for todo %s", todo_id)
            verdict, reason, feedback, degraded_reason = (
                None,
                "提交记录缺失或不匹配，结果未经独立验收",
                "",
                REVIEW_DEGRADED_UNPARSEABLE,
            )
        else:
            review_state = dict(state)
            review_state["todo_submissions"] = todo_submissions
            verdict, reason, feedback, degraded_reason = await _judge(
                engine,
                review_state,
                todo,
                submission,
                config,
            )

        retry_count = int(state.get("review_retry_count", 0))
        review_attempt = int((submission or {}).get("review_attempt") or retry_count + 1)
        if verdict == REVIEW_VERDICT_FAIL and retry_count >= MAX_REVIEW_RETRIES:
            verdict = None
            degraded_reason = REVIEW_DEGRADED_RETRY_EXHAUSTED
            reason = f"整改重试达到上限，结果未经独立验收：{reason}"

        review_record = {
            "schema_version": HARNESS_STATE_SCHEMA_VERSION,
            "submission_id": (submission or {}).get("submission_id", ""),
            "review_attempt": review_attempt,
            "verdict": verdict or TODO_STATUS_COMPLETED_UNVERIFIED,
            "reason": reason,
            "feedback": feedback,
            "degraded_reason": degraded_reason,
        }
        review_history = _append_review_history(state, todo_id, review_record)
        evidence_cursor = max(
            len(state.get("tool_results") or []),
            int(state.get("reviewed_tool_results_count", 0)),
        )

        if verdict == REVIEW_VERDICT_FAIL:
            todo["status"] = TODO_STATUS_REVISION_REQUIRED
            todo["review_reason"] = reason
            todo["review_feedback"] = feedback
            plan_todos[index] = todo
            logger.info(
                "Harness review plan=%s todo=%s attempt=%d verdict=fail status=%s",
                state.get("plan_id", ""),
                todo_id,
                review_attempt,
                TODO_STATUS_REVISION_REQUIRED,
            )
            evidence = empty_evidence(todo_id, evidence_cursor)
            update = {
                "plan_todos": plan_todos,
                "todo_submissions": todo_submissions,
                "review_history": review_history,
                "review_retry_count": retry_count + 1,
                "review_feedback": feedback,
                "reviewed_tool_results_count": evidence_cursor,
                "current_evidence_manifest": evidence,
                "current_todo_checkpoint": build_checkpoint(
                    plan_id=str(state.get("plan_id") or ""),
                    todo=todo,
                    index=index,
                    evidence=evidence,
                    review_feedback=feedback,
                    last_submission_id=str((submission or {}).get("submission_id") or ""),
                    submission=submission,
                ),
            }
            rework, seen_update = system_message(
                state, FOOT_HARNESS, review_failed_text(plan_todos, index, reason, feedback)
            )
            update.update({"messages": [rework], **seen_update})
            revision = await persist_harness_update(state, update, config)
            if revision is not None:
                update["harness_revision"] = revision
            await dispatch_harness_event(
                CUSTOM_EVENT_TODO_STATUS,
                {
                    "schema_version": HARNESS_STATE_SCHEMA_VERSION,
                    "plan_id": state.get("plan_id", ""),
                    "index": index,
                    "todo_id": todo_id,
                    "status": TODO_STATUS_REVISION_REQUIRED,
                    "verdict": REVIEW_VERDICT_FAIL,
                    "reason": reason,
                    "feedback": feedback,
                    "review_attempt": review_attempt,
                    "revision": update.get("harness_revision", 0),
                },
                config,
            )
            return update

        terminal_status = TODO_STATUS_COMPLETED if verdict == REVIEW_VERDICT_PASS else TODO_STATUS_COMPLETED_UNVERIFIED
        todo["status"] = terminal_status
        todo["review_reason"] = reason
        if degraded_reason:
            todo["degraded_reason"] = degraded_reason
        plan_todos[index] = todo
        logger.info(
            "Harness review plan=%s todo=%s attempt=%d verdict=%s status=%s degraded=%s",
            state.get("plan_id", ""),
            todo_id,
            review_attempt,
            verdict or "unverified",
            terminal_status,
            degraded_reason,
        )
        next_index = index + 1
        update: dict[str, Any] = {
            "plan_todos": plan_todos,
            "todo_submissions": todo_submissions,
            "review_history": review_history,
            "current_todo_index": next_index,
            "review_retry_count": 0,
            "review_feedback": "",
            "reviewed_tool_results_count": evidence_cursor,
            "current_todo_checkpoint": None,
            "current_evidence_manifest": None,
        }
        if next_index < len(plan_todos):
            next_todo = plan_todos[next_index]
            next_todo["status"] = TODO_STATUS_IN_PROGRESS
            plan_todos[next_index] = next_todo
            evidence = empty_evidence(str(next_todo.get("id") or ""), evidence_cursor)
            update["current_evidence_manifest"] = evidence
            update["current_todo_checkpoint"] = build_checkpoint(
                plan_id=str(state.get("plan_id") or ""),
                todo=next_todo,
                index=next_index,
                evidence=evidence,
            )
            await dispatch_harness_event(
                CUSTOM_EVENT_TODO_STATUS,
                {
                    "schema_version": HARNESS_STATE_SCHEMA_VERSION,
                    "plan_id": state.get("plan_id", ""),
                    "index": next_index,
                    "todo_id": next_todo.get("id", ""),
                    "status": TODO_STATUS_IN_PROGRESS,
                },
                config,
            )
            pointer, seen_update = todo_pointer_message(state, plan_todos, next_index)
            update.update({"messages": [pointer], **seen_update})
        revision = await persist_harness_update(state, update, config)
        if revision is not None:
            update["harness_revision"] = revision
        await dispatch_harness_event(
            CUSTOM_EVENT_TODO_STATUS,
            {
                "schema_version": HARNESS_STATE_SCHEMA_VERSION,
                "plan_id": state.get("plan_id", ""),
                "index": index,
                "todo_id": todo_id,
                "status": terminal_status,
                "verdict": verdict or "unverified",
                "reason": reason,
                "degraded_reason": degraded_reason,
                "review_attempt": review_attempt,
                "revision": update.get("harness_revision", 0),
            },
            config,
        )
        return update

    return review_node
