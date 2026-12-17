from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.hooks.boundary import guard_not_in_hook
from app.skills.constants import (
    SKILL_SCRIPT_EXECUTE_ROUTE,
    SKILL_SCRIPT_EXECUTE_SEALED_ROUTE,
    SKILL_SCRIPT_GATEWAY_TIMEOUT_SECONDS,
    SKILL_SCRIPT_GRANT_ROUTE,
    SKILL_SCRIPT_REVOKE_ROUTE,
)


class SkillScriptExecuteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    thread_id: str
    tool_call_id: str
    skill_name: str
    expected_dir_hash: str
    path: str
    argv: list[str] = Field(default_factory=list)
    timeout_seconds: int
    network_hosts: list[str] = Field(default_factory=list)


class SealedScriptExecuteRequest(BaseModel):
    """sealed 企业 Skill 的 run_script：以 UUID 定位，联网声明由宿主从本地表取（不限制网站，只决定助手未就绪时是否报错）。"""

    model_config = ConfigDict(extra="forbid")

    thread_id: str
    tool_call_id: str
    skill_uuid: str
    version_uuid: str
    path: str
    argv: list[str] = Field(default_factory=list)
    timeout_seconds: int


class SkillScriptExecuteResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: str
    exit_code: int
    stdout: str
    stderr: str
    duration_ms: int
    truncated: bool
    # sealed 路径：同一 tool_call_id 重放时为 True，脚本没有再次执行。
    replayed: bool = False


class SkillScriptMixin:
    async def skill_script_execute(self, request: SkillScriptExecuteRequest) -> SkillScriptExecuteResult:
        data = await self._post_json(
            SKILL_SCRIPT_EXECUTE_ROUTE,
            request.model_dump(mode="json"),
            SKILL_SCRIPT_GATEWAY_TIMEOUT_SECONDS,
        )
        return SkillScriptExecuteResult.model_validate(data)

    async def skill_script_execute_sealed(self, request: SealedScriptExecuteRequest) -> SkillScriptExecuteResult:
        guard_not_in_hook("sealed script gateway")
        data = await self._post_json(
            SKILL_SCRIPT_EXECUTE_SEALED_ROUTE,
            request.model_dump(mode="json"),
            SKILL_SCRIPT_GATEWAY_TIMEOUT_SECONDS,
        )
        return SkillScriptExecuteResult.model_validate(data)

    async def skill_script_grant(
        self,
        *,
        thread_id: str,
        skill_name: str,
        expected_dir_hash: str,
        source_path: str,
    ) -> dict[str, Any]:
        data = await self._post_json(
            SKILL_SCRIPT_GRANT_ROUTE,
            {
                "thread_id": thread_id,
                "skill_name": skill_name,
                "expected_dir_hash": expected_dir_hash,
                "source_path": source_path,
            },
            15.0,
        )
        return dict(data) if isinstance(data, dict) else {}

    async def skill_script_revoke(self, *, thread_id: str, skill_name: str | None = None) -> dict[str, Any]:
        data = await self._post_json(
            SKILL_SCRIPT_REVOKE_ROUTE,
            {"thread_id": thread_id, "skill_name": skill_name},
            15.0,
        )
        return dict(data) if isinstance(data, dict) else {}
