"""Long-term memory tools — read/append via dedicated Rust Security Gateway routes.

Personal memory persists across all projects; project memory is scoped to the
calling thread's workspace uuid resolved by the Rust host. Each entry is either
deep memory (always injected) or experience memory (catalogued by title, full
text fetched on demand).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ValidationError

from app.agent.services.memory_approval import (
    MEMORY_APPROVAL_METADATA_KEY,
    validate_memory_attestation,
)
from app.agent.services.memory_write_protocol import is_thread_memory_call
from app.agent.services.tool_protocol import MEMORY_WRITE_ACTIONS
from app.config import config
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools import memory_actions as actions
from app.tools.memory_card_precheck import CARD_FIELD_CONTEXT_UNAVAILABLE, memory_card_precheck
from app.tools.memory_constants import (
    MEMORY_ACTION_APPEND,
    MEMORY_ACTION_FORGET,
    MEMORY_ACTION_GET,
    MEMORY_ACTION_READ,
    MEMORY_ACTION_SEARCH,
    MEMORY_ACTION_UPDATE,
    MEMORY_BLOCK_EMPTY,
    MEMORY_CATALOG_MORE,
    MEMORY_HEADING_CATALOG,
    MEMORY_HEADING_CATALOG_PROJECT,
    MEMORY_HEADING_CATALOG_USER,
    MEMORY_HEADING_PROJECT_DEEP,
    MEMORY_HEADING_USER_DEEP,
    MEMORY_KIND_DEEP,
    MEMORY_LONG_TERM_SCOPES,
    MEMORY_SCOPE_PROJECT,
    MEMORY_SCOPE_USER,
    MEMORY_SCOPES,
)
from app.tools.memory_error_constants import MEMORY_NO_PROJECT_CODES
from app.tools.memory_inputs import MEMORY_ACTION_FIELDS, MemoryInput
from app.tools.memory_preflight import memory_preflight
from app.tools.memory_schema_constants import MEMORY_TOOL_DESCRIPTION
from app.tools.thread_memory import load_thread_memory, run_thread_memory
from app.tools.tool_errors import ToolArgumentError, validation_details

logger = logging.getLogger(__name__)

_SYNTHETIC_THREAD_PREFIXES = ("fork-skill-", "subagent-")
_MISSING_THREAD_MESSAGE = "Failed to access memory: missing parent thread context."


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


@dataclass(frozen=True, slots=True)
class LongTermMemory:
    """注入用的视图：主回答用深刻记忆加经验目录，规划只用深刻记忆（两者进 system 快照段）；
    ``thread`` 是会话级记忆的每轮 head 取值，None 表示本轮不出值。"""

    full: str = ""
    deep: str = ""
    thread: str | None = None


async def load_long_term_memory(thread_id: str) -> LongTermMemory:
    """Load user + project memory for system prompt injection (best-effort)."""
    thread_id = thread_id.strip()
    if not thread_id:
        logger.warning("Skipping long-term memory load: missing thread context")
        return LongTermMemory()
    proxy = _proxy()
    user = await _read_for_prompt(proxy, MEMORY_SCOPE_USER, thread_id)
    project = await _read_for_prompt(proxy, MEMORY_SCOPE_PROJECT, thread_id)
    return LongTermMemory(
        full=format_long_term_memory(user, project),
        deep=format_deep_memory(user, project),
        thread=await load_thread_memory(thread_id, proxy),
    )


async def _read_for_prompt(proxy: RustSecurityProxy, scope: str, thread_id: str) -> dict[str, Any] | None:
    try:
        return await proxy.memory_read(scope, thread_id)
    except Exception as e:
        # 没有项目工作区的会话读项目记忆必然失败，不算异常。
        if scope != MEMORY_SCOPE_PROJECT or not any(code in str(e) for code in MEMORY_NO_PROJECT_CODES):
            logger.warning("memory_read(%s) failed: %s", scope, e)
        return None


def _deep_section(heading: str, data: dict[str, Any] | None) -> str:
    lines = [f"- {' '.join(str(entry.get('text') or '').split())}" for entry in (data or {}).get("deep") or []]
    lines = [line for line in lines if line != "- "]
    return "\n".join([heading, *lines]) if lines else ""


def _catalog_section(heading: str, data: dict[str, Any] | None) -> str:
    catalog = list((data or {}).get("experience_catalog") or [])
    total = max(int((data or {}).get("experience_total") or 0), len(catalog))
    if not total:
        return ""
    lines = [heading.format(total=total)]
    lines.extend(f"- [{item.get('short_id')}] {' '.join(str(item.get('title') or '').split())}" for item in catalog)
    if total > len(catalog):
        lines.append(MEMORY_CATALOG_MORE.format(count=total - len(catalog)))
    return "\n".join(lines)


def format_deep_memory(user: dict[str, Any] | None, project: dict[str, Any] | None) -> str:
    """Deep memory only, for planners; empty string when there is none."""
    sections = [
        _deep_section(MEMORY_HEADING_USER_DEEP, user),
        _deep_section(MEMORY_HEADING_PROJECT_DEEP, project),
    ]
    return "\n\n".join(section for section in sections if section)


def format_long_term_memory(user: dict[str, Any] | None, project: dict[str, Any] | None) -> str:
    """Body of ``<long_term_memory>``; empty string only when both reads failed."""
    if user is None and project is None:
        return ""
    catalog = [
        section
        for section in (
            _catalog_section(MEMORY_HEADING_CATALOG_PROJECT, project),
            _catalog_section(MEMORY_HEADING_CATALOG_USER, user),
        )
        if section
    ]
    sections = [format_deep_memory(user, project)]
    if catalog:
        sections.append("\n".join([MEMORY_HEADING_CATALOG, *catalog]))
    return "\n\n".join(section for section in sections if section) or MEMORY_BLOCK_EMPTY


async def prepare_memory_approval(
    card: dict[str, Any],
    tool_input: dict[str, Any],
    thread_id: str,
) -> tuple[dict[str, Any], str]:
    """长期记忆弹卡前：放行返回 ``(补全后的卡片, "")``，拦下返回 ``(原卡片, 给模型的回执)``。编号核对同执行时
    （注定失败的不弹卡）；完全重复的 append 不弹卡、回 ``duplicate``；放行时并进合卡键与展示字段（Q-286）。"""
    action = str(tool_input.get("action") or "")
    if blocked := await memory_preflight(action, tool_input, thread_id, _proxy):
        return card, blocked
    extra, duplicate = await memory_card_precheck(_proxy(), tool_input, thread_id)
    if duplicate:
        return card, duplicate
    return {**card, **extra, **await memory_approval_context(tool_input, thread_id)}, ""


async def memory_approval_context(tool_input: dict[str, Any], thread_id: str) -> dict[str, Any]:
    """确认卡片要展示的现状：修改对象当前的范围、种类与标题，写成深刻记忆时该范围的已用额度。
    只用于展示，不参与审批哈希；读不到时返回已知部分并标 ``context_unavailable``。"""
    action = str(tool_input.get("action") or "")
    scope = str(tool_input.get("scope") or "")
    extra: dict[str, Any] = {}
    exclude_id = ""
    try:
        proxy = _proxy()
        if action in {MEMORY_ACTION_UPDATE, MEMORY_ACTION_FORGET}:
            entry = await proxy.memory_get(str(tool_input.get("memory_id") or ""), thread_id)
            if not entry:
                return extra
            scope = str(entry.get("scope") or "")
            extra.update(
                scope=scope,
                current_kind=str(entry.get("kind") or ""),
                current_title=str(entry.get("title") or ""),
            )
            exclude_id = str(entry.get("id") or "")
        target_kind = str(tool_input.get("kind") or extra.get("current_kind") or "")
        if action != MEMORY_ACTION_FORGET and target_kind == MEMORY_KIND_DEEP and scope in MEMORY_LONG_TERM_SCOPES:
            data = await proxy.memory_read(scope, thread_id)
            deep = [item for item in data.get("deep") or [] if item.get("id") != exclude_id]
            extra["deep_usage"] = {
                "entries": len(deep),
                "chars": sum(len(str(item.get("text") or "")) for item in deep),
            }
    except Exception as e:
        logger.warning("memory approval context unavailable: %s", e)
        extra[CARD_FIELD_CONTEXT_UNAVAILABLE] = True
    return extra


class MemoryTool(BaseTool):
    """Read and maintain durable user or project memory."""

    name: str = "memory"
    description: str = MEMORY_TOOL_DESCRIPTION
    args_schema: type[BaseModel] = MemoryInput

    @property
    def tool_call_schema(self) -> type[BaseModel]:
        return MemoryInput

    def _parse_input(self, tool_input: str | dict, tool_call_id: str | None) -> str | dict[str, Any]:
        if isinstance(tool_input, str):
            raise ValueError("memory requires an object input with an action")
        try:
            return MemoryInput.model_validate(tool_input).root.model_dump()
        except ValidationError as error:
            # 入参校验：包成 ToolArgumentError，回执里列出该 action 支持的参数。
            raise ToolArgumentError(validation_details(error, MEMORY_ACTION_FIELDS)) from error

    def _run(self, **kwargs: Any) -> str:
        raise NotImplementedError("memory is async-only")

    async def _arun(
        self,
        action: str,
        config: RunnableConfig = None,  # type: ignore[assignment]
        **kwargs: Any,
    ) -> str:
        if (
            action in {MEMORY_ACTION_READ, MEMORY_ACTION_SEARCH, MEMORY_ACTION_APPEND}
            and kwargs.get("scope") not in MEMORY_SCOPES
        ):
            return actions.invalid_scope_message(kwargs.get("scope"))
        thread_id = _memory_thread_id(config)
        if not thread_id:
            return _MISSING_THREAD_MESSAGE
        # 按编号操作：传了 scope 就核对条目实际范围，缺修订号时附当前修订号报错。
        if blocked := await memory_preflight(action, kwargs, thread_id, _proxy):
            return blocked
        # 与免审批判定同一处分流：落在会话级记忆的调用只走 thread 路由，碰不到长期记忆。
        if is_thread_memory_call(action, kwargs):
            return await run_thread_memory(action, thread_id, kwargs)
        if action in MEMORY_WRITE_ACTIONS:
            metadata = config.get("metadata") if isinstance(config, dict) else None
            raw_attestation = metadata.get(MEMORY_APPROVAL_METADATA_KEY) if isinstance(metadata, dict) else None
            attestation = validate_memory_attestation(
                raw_attestation,
                tool_name="memory",
                tool_input={"action": action, **kwargs},
                parent_thread_id=thread_id,
            )
            if attestation is None:
                return "Error: memory write requires a valid single-call approval."
            attestation_payload = attestation.to_dict()
        else:
            attestation_payload = None
        return await _dispatch_long_term(action, thread_id, kwargs, attestation_payload)


async def _dispatch_long_term(
    action: str, thread_id: str, kwargs: dict[str, Any], attestation: actions.Attestation | None
) -> str:
    proxy = _proxy()
    kind, title = kwargs.get("kind"), kwargs.get("title")
    if action == MEMORY_ACTION_READ:
        return await actions.memory_read(proxy, kwargs["scope"], thread_id)
    if action == MEMORY_ACTION_SEARCH:
        return await actions.memory_search(
            proxy, kwargs["scope"], kwargs["query"], thread_id, kwargs["limit"], kwargs["tags"], kind
        )
    if action == MEMORY_ACTION_GET:
        return await actions.memory_get(proxy, kwargs["memory_id"], thread_id)
    if action == MEMORY_ACTION_APPEND:
        return await actions.memory_append(
            proxy, kwargs["scope"], kwargs["text"], thread_id, kwargs["tags"], attestation, kind=kind, title=title
        )
    if action == MEMORY_ACTION_UPDATE:
        return await actions.memory_update(
            proxy,
            kwargs["memory_id"],
            kwargs["text"],
            thread_id,
            kwargs["expected_revision"],
            kwargs["tags"],
            attestation,
            kind=kind,
            title=title,
        )
    if action == MEMORY_ACTION_FORGET:
        return await actions.memory_forget(
            proxy, kwargs["memory_id"], thread_id, kwargs["expected_revision"], attestation
        )
    raise ValueError(f"Unsupported memory action: {action}")


def _memory_thread_id(config: RunnableConfig) -> str:
    """Resolve only a persistent parent thread, never a child graph namespace."""
    candidates: list[object] = [current_thread_id.get()]
    if isinstance(config, dict):
        metadata = config.get("metadata")
        configurable = config.get("configurable")
        if isinstance(metadata, dict):
            candidates.extend(
                [
                    metadata.get("parent_thread_id"),
                    metadata.get("thread_id"),
                ]
            )
        if isinstance(configurable, dict):
            candidates.extend(
                [
                    configurable.get("parent_thread_id"),
                    configurable.get("thread_id"),
                ]
            )
    for candidate in candidates:
        thread_id = str(candidate or "").strip()
        if thread_id and not thread_id.startswith(_SYNTHETIC_THREAD_PREFIXES):
            return thread_id
    return ""


memory = MemoryTool()

ALL_MEMORY_TOOLS = [memory]
