"""Harness completion summary node."""

import asyncio
import logging
from typing import Optional

from app.agent.constants import (
    CUSTOM_EVENT_HARNESS_SUMMARY,
    HARNESS_AUX_LLM_TIMEOUT_SECONDS,
    HARNESS_AUX_RETRY_BACKOFF_SECONDS,
    HARNESS_STATE_SCHEMA_VERSION,
    RETRY_SOURCE_HARNESS,
    TODO_STATUS_COMPLETED_UNVERIFIED,
)
from app.agent.context.harness_llm import (
    ROLE_SUMMARY,
    harness_conversation_id,
    isolated_harness_llm,
)
from app.agent.context.project_instructions import project_instructions_block
from app.agent.context.usage_log import CALL_KIND_HARNESS_SUMMARY, record_call_usage
from app.agent.llm_retry import ainvoke_with_retry
from app.agent.model_slots import SLOT_CRITIC, slot_model_or_agent
from app.agent.prompts.harness_nodes import HARNESS_END_SYSTEM_PROMPT, build_end_user_prompt
from app.agent.services.tool_call_utils import extract_usage
from app.agent.slot_effort import bind_effort, role_slot_effort
from app.agent.state import AgentState
from app.llm.engine import LLMEngine
from app.primitives.config import RunnableConfig
from app.primitives.messages import HumanMessage, SystemMessage

from .harness import (
    dispatch_harness_event,
    dispatch_harness_usage,
    persist_harness_update,
    thread_id_from_config,
)

logger = logging.getLogger(__name__)


def make_end_node(engine: LLMEngine):
    """Create the node that summarizes a completed Harness plan."""

    async def end_node(
        state: AgentState,
        config: Optional[RunnableConfig] = None,  # noqa: UP045
    ) -> dict:
        plan_todos = state.get("plan_todos") or []
        records = [
            {
                "content": todo.get("content", ""),
                "status": (TODO_STATUS_COMPLETED_UNVERIFIED if todo.get("forced_pass") else todo.get("status", "")),
                "reason": todo.get("review_reason", ""),
            }
            for todo in plan_todos
        ]
        model_id = slot_model_or_agent(state.get("model_config", {}), SLOT_CRITIC)
        end_system_prompt = (
            f"{HARNESS_END_SYSTEM_PROMPT}{project_instructions_block(state.get('project_agent_instructions'))}"
        )

        try:
            async with asyncio.timeout(HARNESS_AUX_LLM_TIMEOUT_SECONDS):
                # 与 `isolated_harness_llm` 快照的 request_options 同源（同一角色、同一模型）。
                llm = bind_effort(await engine.get_model(model_id), role_slot_effort(ROLE_SUMMARY, model_id))
                end_messages = [
                    SystemMessage(content=end_system_prompt),
                    HumanMessage(
                        content=build_end_user_prompt(
                            state.get("task_brief") or "",
                            records,
                        )
                    ),
                ]
                thread_id = thread_id_from_config(config)
                with isolated_harness_llm(
                    conversation_id=harness_conversation_id(
                        thread_id,
                        ROLE_SUMMARY,
                        plan_id=str(state.get("plan_id") or ""),
                    ),
                    role=ROLE_SUMMARY,
                    system_content=end_system_prompt,
                    messages=end_messages[1:],
                    model_key=model_id,
                    project_instructions_fingerprint=str(state.get("project_agent_instructions_fingerprint") or ""),
                ):
                    response = await ainvoke_with_retry(
                        lambda: llm.ainvoke(end_messages),
                        source=RETRY_SOURCE_HARNESS,
                        config=config,
                        thread_id=thread_id,
                        model_key=model_id,
                        backoff=HARNESS_AUX_RETRY_BACKOFF_SECONDS,
                    )
                usage = extract_usage(response)
                record_call_usage(
                    thread_id=thread_id,
                    turn=int(state.get("iteration", 0)),
                    model_key=model_id,
                    usage=usage,
                    call_kind=CALL_KIND_HARNESS_SUMMARY,
                )
                await dispatch_harness_usage(
                    engine=engine,
                    model_id=model_id,
                    usage=usage,
                    role=ROLE_SUMMARY,
                    config=config,
                )
            summary = str(getattr(response, "content", "") or "").strip()
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Harness end node failed; skipping summary")
            update = {"final_summary": ""}
            revision = await persist_harness_update(
                state,
                update,
                config,
                lifecycle="completed",
            )
            if revision is None:
                return {}
            update["harness_revision"] = revision
            return update

        update = {"final_summary": summary}
        try:
            revision = await persist_harness_update(
                state,
                update,
                config,
                lifecycle="completed",
            )
            if revision is not None:
                update["harness_revision"] = revision
        except Exception:
            logger.exception("Failed to mark Harness snapshot completed")
            return {}
        if not summary:
            return update
        await dispatch_harness_event(
            CUSTOM_EVENT_HARNESS_SUMMARY,
            {
                "schema_version": HARNESS_STATE_SCHEMA_VERSION,
                "plan_id": state.get("plan_id", ""),
                "revision": update.get("harness_revision", 0),
                "summary": summary,
            },
            config,
        )
        return update

    return end_node
