"""Build the bounded reusable-subagent catalog injected into an agent turn."""

import json
import logging
from typing import Any, Optional

from app.agent.eventbus.constants import META_SUBAGENT_CAPABILITY, META_SUBAGENT_INSTANCE_ID, META_WORKER_ID
from app.agent.runtime.run_config import METADATA_PARENT_THREAD_ID
from app.agent.state import AgentState
from app.agent.subagent_store import SubagentStore
from app.agent.team.policy import team_from
from app.primitives.config import RunnableConfig
from app.primitives.messages import HumanMessage, SystemMessage
from app.runtime.context import current_thread_id

logger = logging.getLogger(__name__)


def subagent_context(
    state: AgentState | dict[str, Any],
    config: Optional[RunnableConfig] = None,  # noqa: UP045
) -> dict[str, str]:
    """Resolve child identity from state first, then Runnable metadata."""
    metadata = config.get("metadata") if isinstance(config, dict) else None
    metadata = metadata if isinstance(metadata, dict) else {}

    def _value(key: str) -> str:
        return str(state.get(key) or metadata.get(key) or "")

    return {
        "worker_id": _value(META_WORKER_ID),
        "instance_thread_id": _value(META_SUBAGENT_INSTANCE_ID),
        "capability": _value(META_SUBAGENT_CAPABILITY).strip().lower(),
        "parent_thread_id": _value(METADATA_PARENT_THREAD_ID),
    }


def worker_event_fields(
    state: AgentState | dict[str, Any],
    config: Optional[RunnableConfig] = None,  # noqa: UP045
) -> dict[str, str]:
    """Return the stable worker identity carried by agent lifecycle events."""
    context = subagent_context(state, config)
    if not (context["worker_id"] or context["instance_thread_id"]):
        return {}
    return {
        "worker_id": context["worker_id"],
        "instance_thread_id": context["instance_thread_id"],
        "role": "subagent",
        "capability": context["capability"],
    }


def insert_available_subagents_message(
    messages: list,
    catalog_message: SystemMessage | None,
) -> list:
    """Keep the catalog immediately before the latest user turn."""
    if catalog_message is None:
        return list(messages)
    latest_user_index = next(
        (index for index in range(len(messages) - 1, -1, -1) if isinstance(messages[index], HumanMessage)),
        len(messages),
    )
    return [
        *messages[:latest_user_index],
        catalog_message,
        *messages[latest_user_index:],
    ]


async def available_subagents_message(
    state: AgentState | dict[str, Any],
    config: Optional[RunnableConfig],  # noqa: UP045
) -> SystemMessage | None:
    """Build a bounded, ephemeral tail catalog for the main Agent only."""
    # 办公室对话的成员也存在实例表里，但负责人按团队名单派活，不看 operator 实例目录。
    if subagent_context(state, config)["capability"] or team_from(state):
        return None
    text = await subagent_catalog_text(current_thread_id.get() or "")
    return SystemMessage(content=text) if text else None


async def subagent_catalog_text(thread_id: str) -> str:
    """可复用子代理实例目录；没有实例或读不到时为空串。"""
    if not thread_id:
        return ""
    try:
        instances = await SubagentStore().list(thread_id)
    except Exception:
        logger.debug("Reusable subagent catalog unavailable", exc_info=True)
        return ""
    if not instances:
        return ""
    items = []
    for item in sorted(
        instances,
        key=lambda value: str(value.get("instance_id") or ""),
    )[:20]:
        routing = item.get("routing") if isinstance(item.get("routing"), dict) else {}
        items.append(
            {
                "instance_id": str(item.get("instance_id") or ""),
                "status": str(item.get("status") or ""),
                "last_task": str(routing.get("last_task") or "")[:240],
                "continuation_summary": str(routing.get("continuation_summary") or "")[:480],
                "revision": int(item.get("revision") or 0),
            }
        )
    return (
        "<available_subagents>\n"
        + json.dumps(items, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        + "\n</available_subagents>\n"
        "Prefer reusing a non-running operator instance_id that matches the current task; "
        "create a new instance only when there is no reliable match."
    )
