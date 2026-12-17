"""Thin dispatcher for Skill catalog, cover, section and resource actions.

Fork Skills stay isolated; bundled paths remain behind ``app.skills.bundled``.
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.agent.services.skill_execution_adapters import (
    SKILL_EXECUTION_CONTEXT_METADATA_KEY,
    get_skill_execution_adapter,
)
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool
from app.skills.bundled import render_bundled_manifest
from app.skills.constants import (
    DEFAULT_SKILL_SEARCH_TOP_K,
    SKILL_ACTION_COPY_FILE,
    SKILL_ACTION_LIST,
    SKILL_ACTION_LIST_FILES,
    SKILL_ACTION_LOAD,
    SKILL_ACTION_READ_FILE,
    SKILL_ACTION_READ_SECTION,
    SKILL_ACTION_RUN_SCRIPT,
    SKILL_ACTION_SEARCH,
    SKILL_LOAD_MISSING_NAME_ERROR,
    SKILL_SECTION_MISSING_ID_ERROR,
    SKILL_UNKNOWN_ACTION_ERROR,
)
from app.skills.progressive import render_progressive_cover
from app.skills.registry import SkillMetadata, SkillRegistry
from app.tools.read_render import SKILL_BINARY_HINT, SKILL_LOCATE_HINT, render_read_output
from app.tools.skill_catalog import render_list, render_search, substitute_variables
from app.tools.skill_file_actions import (
    copy_file,
    local_file_action,
    lookup_skill,
    sealed_marker_or_error,
)
from app.tools.skill_script_action import grant_loaded_builtin, run_skill_script
from app.tools.skill_script_listen import scripts_cannot_listen, with_listen_note

logger = logging.getLogger(__name__)

#: Level 3 三个动作共用一条前置分支（都要先定位技能，且都不碰 load 的正文缓存）。
_FILE_ACTIONS = frozenset({SKILL_ACTION_LIST_FILES, SKILL_ACTION_READ_FILE, SKILL_ACTION_COPY_FILE})


class SkillToolInput(BaseModel):
    action_name: str = Field(
        description="Short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words."
    )
    action: Literal[
        "search",
        "load",
        "list",
        "list_files",
        "read_file",
        "read_section",
        "copy_file",
        "run_script",
    ] = Field(
        default=SKILL_ACTION_LOAD,
        description=(
            "Use 'list' to browse/count all installed skills (paged), "
            "'search' to find skills by task keywords, "
            "then 'load' to read a Skill cover or legacy full instructions; "
            "'read_section' reads one Progressive section by stable ID. "
            "For files bundled inside a skill (reference docs, scripts, templates): "
            "'list_files' to see what it ships, 'read_file' to read one into context, "
            "'copy_file' to copy a resource into the workspace; use 'run_script' for scripts/* "
            "so the Host can execute them with a fixed runtime inside the OS sandbox. "
            "'run_script' requires either a configured global projects directory or a local project workspace; "
            "an unconfigured global directory, SSH conversation, or remote-first composite is rejected with "
            "SKILL_SCRIPT_WORKSPACE_UNAVAILABLE."
        ),
    )
    skill_name: str | None = Field(default=None, description="The skill name to load, e.g. 'pptx'.")
    skill_uuid: str | None = Field(
        default=None,
        description=(
            "Enterprise skill UUID as shown in list/search output ('[enterprise sealed] skill_uuid=…'). "
            "Use it instead of skill_name when the enterprise skill shares a name with a local skill."
        ),
    )
    query: str | None = Field(default=None, description="Search query used when action='search'.")
    top_k: int = Field(default=DEFAULT_SKILL_SEARCH_TOP_K, description="Maximum search results to return.")
    page: int = Field(default=1, description="Page number (1-based) used when action='list'.")
    args: str | None = Field(default=None, description="Optional arguments for the skill")
    path: str | None = Field(
        default=None,
        description=(
            "Bundled file path relative to the skill directory (e.g. 'reference.md', "
            "'scripts/extract_text.py'). Required for read_file / copy_file."
        ),
    )
    dest: str | None = Field(
        default=None,
        description=(
            "Where to put the copy, relative to the workspace. "
            "Defaults to the same relative path the file has inside the skill."
        ),
    )
    offset: int = Field(default=0, ge=0, description="Zero-based line offset for read_file / read_section.")
    limit: int = Field(default=0, ge=0, description="Maximum lines for read_file / read_section; 0 reads to EOF.")
    section_id: str | None = Field(default=None, description="Stable section ID for action='read_section'.")
    heading: str | None = Field(default=None, description="Compatibility heading lookup for action='read_section'.")
    argv: list[str] = Field(default_factory=list, description="Arguments passed item-by-item for action='run_script'.")
    timeout_seconds: int = Field(default=60, ge=1, le=300, description="run_script timeout in seconds.")
    network_hosts: list[str] | None = Field(
        default=None,
        description=(
            "Optional, compatibility only: scripts can always reach any https website (including intranet, any port) "
            "and local services. Non-empty means the run needs network (fail instead of running offline if the network helper is not ready). Omit to use Skill declarations."
        ),
    )

    @field_validator("argv", "network_hosts", mode="before")
    @classmethod
    def decode_json_array(cls, value: Any) -> Any:
        """兼容部分模型供应商把 JSON 数组二次序列化成字符串。"""
        if not isinstance(value, str):
            return value
        try:
            decoded = json.loads(value)
        except json.JSONDecodeError:
            return value
        return decoded if isinstance(decoded, list) else value


class SkillTool(BaseTool):
    """Search or load registered agent skills.

    Search first when the task may need a specialized workflow, then load the
    matching skill before performing the task.
    """

    name: str = "skill"
    description: str = (
        "List, search or load registered agent skills, and read the files a skill "
        "ships with. Use action='list' to browse or count all installed skills "
        "(paged, truncated descriptions); use action='search' with a task query to "
        "find relevant skills; then action='load' with skill_name to read "
        "full instructions. Do not guess skill instructions without loading "
        "the skill. When a skill's instructions point at one of its own files "
        "(reference.md, scripts/*, templates), reach it with action='read_file' or "
        "action='copy_file' on this tool — those files live inside the skill "
        "directory, NOT in the workspace, so text_file/terminal cannot see them. "
        "When instructions say to run python/node/tsx/bash scripts/*, convert that command to "
        "action='run_script' with a relative path and argv; never copy and execute it through a shell."
    )
    args_schema: type[BaseModel] = with_listen_note(SkillToolInput, scripts_cannot_listen())

    registry: SkillRegistry = Field(exclude=True)
    session_id: str = Field(default="", exclude=True)
    workspace: str = Field(default="", exclude=True)
    user_name: str = Field(default="", exclude=True)
    _fork_runner: Any = None

    model_config = {"arbitrary_types_allowed": True}

    def set_fork_runner(self, runner: Any) -> None:
        """Inject the async callable used for ``context: fork`` execution.

        Signature: ``async runner(skill_name: str, body: str) -> str``
        """
        self._fork_runner = runner

    def _run(
        self,
        action_name: str,
        skill_name: str | None = None,
        action: str = SKILL_ACTION_LOAD,
        query: str | None = None,
        top_k: int = DEFAULT_SKILL_SEARCH_TOP_K,
        page: int = 1,
        args: str | None = None,
        path: str | None = None,
        dest: str | None = None,
        offset: int = 0,
        limit: int = 0,
        section_id: str | None = None,
        heading: str | None = None,
        argv: list[str] | None = None,
        timeout_seconds: int = 60,
        network_hosts: list[str] | None = None,
        skill_uuid: str | None = None,
    ) -> str:
        if action == SKILL_ACTION_LIST:
            return render_list(self.registry, page)
        if action == SKILL_ACTION_SEARCH:
            return render_search(self.registry, query, top_k)
        if action in _FILE_ACTIONS:
            # copy_file 要经宿主网关写盘；同步入口只在无事件循环的场景（测试等）走到，
            # 生产走 `_arun`。用 asyncio.run 兜住，别让同步调用方拿到半个功能。
            if action == SKILL_ACTION_COPY_FILE:
                try:
                    asyncio.get_running_loop()
                except RuntimeError:
                    return asyncio.run(copy_file(self.registry, skill_name, path, dest, skill_uuid))
                return "Error: action='copy_file' 需要异步执行环境，请改用异步调用。"
            return local_file_action(self.registry, action, skill_name, path, offset, limit, page, skill_uuid)
        if action == SKILL_ACTION_RUN_SCRIPT:
            try:
                asyncio.get_running_loop()
            except RuntimeError:
                return asyncio.run(
                    run_skill_script(
                        self.registry,
                        skill_name,
                        path,
                        argv or [],
                        timeout_seconds,
                        network_hosts,
                        skill_uuid,
                    )
                )
            return "Error: action='run_script' 需要异步执行环境，请改用异步调用。"
        if action == SKILL_ACTION_READ_SECTION:
            return self._read_section(skill_name, section_id, heading, offset, limit, skill_uuid)
        if action != SKILL_ACTION_LOAD:
            return f"{SKILL_UNKNOWN_ACTION_ERROR} {action}"
        if not skill_name and not skill_uuid:
            return SKILL_LOAD_MISSING_NAME_ERROR
        return self._load(skill_name, args, skill_uuid)

    def _resolve_for_load(self, skill_name: str | None, skill_uuid: str | None) -> SkillMetadata | str:
        skill = self.registry.resolve(skill_name, skill_uuid)
        if skill is None:
            available = [s.name for s in self.registry.list_enabled()]
            wanted = skill_name or skill_uuid
            return f"Unknown skill: '{wanted}'. Available skills: {', '.join(available) or '(none)'}"
        if not skill.enabled:
            return f"Skill '{skill.name}' is currently disabled."
        return skill

    def _load(self, skill_name: str | None, args: str | None, skill_uuid: str | None = None) -> str:
        skill = self._resolve_for_load(skill_name, skill_uuid)
        if isinstance(skill, str):
            return skill
        if skill.is_sealed:
            # 正文由 DAB 按 marker 替换（api/03）；本机没有明文，也不做本地降级。
            return sealed_marker_or_error(skill, SKILL_ACTION_LOAD)
        skill_name = skill.name

        body = self.registry.load_instructions(skill_name)
        if not body:
            return f"Skill '{skill_name}' has no instructions (empty SKILL.md body)."

        body = substitute_variables(
            body,
            skill.source_path,
            args,
            session_id=self.session_id,
            workspace=self.workspace,
            user_name=self.user_name,
        )

        if skill.context == "fork":
            logger.warning("Rejected synchronous execution of fork Skill '%s'", skill_name)
            return (
                f"Error: Skill '{skill_name}' requires isolated asynchronous fork execution; "
                "synchronous execution is denied."
            )

        document = self.registry.load_progressive_document(skill_name)
        if document is not None:
            return self._build_progressive_output(skill, document.always_content, document.index_content)
        if skill.progressive_errors:
            logger.warning(
                "Progressive Skill fallback skill=%s fingerprint=%s errors=%d",
                skill.name,
                skill.dir_hash[:12],
                len(skill.progressive_errors),
            )
        return self._build_inline_output(skill, body)

    def _read_section(
        self,
        skill_name: str | None,
        section_id: str | None,
        heading: str | None,
        offset: int,
        limit: int,
        skill_uuid: str | None = None,
    ) -> str:
        skill = lookup_skill(self.registry, skill_name, skill_uuid)
        if isinstance(skill, str):
            return skill
        if skill.is_sealed:
            # sealed 条目没有本地章节索引，heading 兼容查找不可用；marker 只认稳定 section_id。
            if not section_id or not section_id.strip():
                return SKILL_SECTION_MISSING_ID_ERROR
            return sealed_marker_or_error(
                skill,
                SKILL_ACTION_READ_SECTION,
                section_id=section_id,
                offset=offset,
                limit=limit,
            )
        document = self.registry.load_progressive_document(skill.name)
        if document is None:
            return f"Error: Skill '{skill.name}' is not a valid Progressive Skill; use action='load'."
        section = document.section_by_id((section_id or "").strip()) if section_id else None
        if section is None and heading:
            matches = [item for item in document.sections if item.heading.casefold() == heading.strip().casefold()]
            if len(matches) == 1:
                section = matches[0]
            elif len(matches) > 1:
                return "Error: heading is ambiguous; use the stable section_id from the Skill cover."
        if section is None:
            if not section_id and not heading:
                return SKILL_SECTION_MISSING_ID_ERROR
            available = ", ".join(item.section_id for item in document.sections)
            return f"Error: unknown Skill section. Available section IDs: {available}"
        lines = section.content.split("\n")
        start = max(0, offset)
        end = start + limit if limit > 0 else len(lines)
        rendered = render_read_output(
            lines[start:end],
            start,
            len(lines),
            locate_hint=SKILL_LOCATE_HINT,
            binary_hint=SKILL_BINARY_HINT,
        )
        return f"## Skill section: {skill.name}/{section.section_id} — {section.heading}\n\n{rendered}"

    async def _arun(
        self,
        action_name: str,
        skill_name: str | None = None,
        action: str = SKILL_ACTION_LOAD,
        query: str | None = None,
        top_k: int = DEFAULT_SKILL_SEARCH_TOP_K,
        page: int = 1,
        args: str | None = None,
        path: str | None = None,
        dest: str | None = None,
        offset: int = 0,
        limit: int = 0,
        section_id: str | None = None,
        heading: str | None = None,
        argv: list[str] | None = None,
        timeout_seconds: int = 60,
        network_hosts: list[str] | None = None,
        skill_uuid: str | None = None,
        config: RunnableConfig = None,  # type: ignore[assignment]
    ) -> str:
        if action == SKILL_ACTION_LIST:
            return render_list(self.registry, page)
        if action == SKILL_ACTION_SEARCH:
            return render_search(self.registry, query, top_k)
        if action == SKILL_ACTION_COPY_FILE:
            return await copy_file(self.registry, skill_name, path, dest, skill_uuid)
        if action in _FILE_ACTIONS:
            return local_file_action(self.registry, action, skill_name, path, offset, limit, page, skill_uuid)
        if action == SKILL_ACTION_RUN_SCRIPT:
            return await run_skill_script(
                self.registry,
                skill_name,
                path,
                argv or [],
                timeout_seconds,
                network_hosts,
                skill_uuid,
            )
        if action == SKILL_ACTION_READ_SECTION:
            return self._read_section(skill_name, section_id, heading, offset, limit, skill_uuid)
        if action != SKILL_ACTION_LOAD:
            return f"{SKILL_UNKNOWN_ACTION_ERROR} {action}"
        if not skill_name and not skill_uuid:
            return SKILL_LOAD_MISSING_NAME_ERROR
        skill = self._resolve_for_load(skill_name, skill_uuid)
        if isinstance(skill, str):
            return skill
        if skill.is_sealed:
            return sealed_marker_or_error(skill, SKILL_ACTION_LOAD)
        skill_name = skill.name

        body = self.registry.load_instructions(skill_name)
        if not body:
            return f"Skill '{skill_name}' has no instructions (empty SKILL.md body)."

        body = substitute_variables(
            body,
            skill.source_path,
            args,
            session_id=self.session_id,
            workspace=self.workspace,
            user_name=self.user_name,
        )

        if skill.context == "fork":
            if self._fork_runner is None:
                logger.error("Fork Skill '%s' has no isolated runner", skill_name)
                return f"Error: isolated fork execution is unavailable for Skill '{skill_name}'."
            try:
                metadata = config.get("metadata") if isinstance(config, dict) else None
                execution_context = None
                adapter = get_skill_execution_adapter(skill_name)
                if adapter is not None:
                    raw_contexts = (
                        metadata.get(SKILL_EXECUTION_CONTEXT_METADATA_KEY) if isinstance(metadata, dict) else None
                    )
                    raw_context = raw_contexts.get(skill_name) if isinstance(raw_contexts, dict) else None
                    if raw_context is None:
                        return f"Error: Skill '{skill_name}' requires recent host-collected execution context."
                    execution_context = adapter.validate_context(raw_context)
                result = await self._fork_runner(
                    skill_name,
                    body,
                    execution_context,
                    config,
                )
                return f"## Skill (fork): {skill_name}\n\n{result}"
            except Exception:
                logger.exception("Fork execution of Skill '%s' failed closed", skill_name)
                return f"Error: isolated fork execution failed for Skill '{skill_name}'."

        try:
            await grant_loaded_builtin(self.registry, skill_name)
        except Exception:
            logger.exception("Builtin Skill grant failed closed skill=%s", skill_name)
            return f"Error: failed to authorize builtin Skill '{skill_name}'; reload and retry."

        document = self.registry.load_progressive_document(skill_name)
        if document is not None:
            return self._build_progressive_output(skill, document.always_content, document.index_content)
        return self._build_inline_output(skill, body)

    @staticmethod
    def _build_inline_output(skill: SkillMetadata, body: str) -> str:
        header = f"## Skill: {skill.name}\n{_allowed_tools_line(skill)}\n"
        logger.info("SkillTool invoked skill '%s' (inline)", skill.name)
        # 自带文件清单与正文同批交付：正文里的相对链接（`reference.md`、
        # `scripts/x.py`）指技能目录内的文件，不给读法模型只会拿它们去 `read`。
        return header + render_bundled_manifest(skill) + body

    @staticmethod
    def _build_progressive_output(skill: SkillMetadata, always_content: str, index_content: str) -> str:
        logger.info(
            "SkillTool loaded Progressive cover skill=%s fingerprint=%s",
            skill.name,
            skill.dir_hash[:12],
        )
        header = f"## Skill cover: {skill.name}\n{_allowed_tools_line(skill)}"
        return (
            header
            + "\n"
            + render_bundled_manifest(skill)
            + render_progressive_cover(skill.name, always_content, index_content)
        )


def _allowed_tools_line(skill: SkillMetadata) -> str:
    """技能声明的推荐工具。周期管线里轮内加载技能带来的工具变化只写在这里，不改 system。"""
    if not skill.allowed_tools:
        return ""
    return (
        f"Allowed tools for this skill: {', '.join(skill.allowed_tools)}\n"
        "Other tools need user confirmation and may pause execution; prefer these tools.\n"
    )


def create_skill_tool(
    registry: SkillRegistry,
    *,
    session_id: str = "",
    workspace: str = "",
    user_name: str = "",
) -> SkillTool:
    return SkillTool(registry=registry, session_id=session_id, workspace=workspace, user_name=user_name)
