"""Agent Skill 安装工具；所有副作用均委托 Host Security Gateway。"""

from __future__ import annotations

import json
from typing import Any, Literal

import httpx
from pydantic import BaseModel, Field, field_validator

from app.agent.runtime.run_config import owner_thread_id
from app.config import config
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool
from app.runtime.context import current_stream_id, current_thread_id, current_turn_id
from app.security_proxy import RustSecurityProxy
from app.skills.constants import (
    SKILL_INSTALL_ACTION_COMMIT,
    SKILL_INSTALL_ACTION_PREVIEW,
    SKILL_INSTALL_APPROVAL_METADATA_KEY,
    SKILL_INSTALL_TOOL_NAME,
)
from app.skills.install_approval import rejection_receipt
from app.skills.install_service import (
    SkillBundleDraft,
    SkillInstallCommitManyRequest,
    SkillInstallCommitRequest,
    SkillInstallPreviewRequest,
    SkillInstallService,
    SkillInstallSource,
)

_PREVIEW_APPROVAL_CACHE: dict[str, dict] = {}
# 审批卡里每个候选最多列出的文件数（批量时只列名字 / 文件数 / 风险，不列文件）。
_APPROVAL_MAX_FILES = 50


class SkillInstallToolInput(BaseModel):
    action_name: str = Field(
        description="Short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words.",
    )
    action: Literal["preview", "commit"] = Field(
        description="preview first; commit only after the user confirms the preview.",
    )
    source: SkillInstallSource | None = Field(
        default=None,
        description=(
            "Typed source for preview (local_directory/local_zip/https_archive/github_repo). "
            "Pass a JSON object; do not serialize the object to a string. A compatibility layer still strictly parses JSON strings produced by older models."
        ),
    )
    preview_token: str | None = Field(
        default=None,
        description="One-time token returned by the Host preview, used by commit.",
    )
    candidate_id: str | None = Field(
        default=None,
        description="ID of the candidate selected in preview, used by commit.",
    )
    candidate_hash: str | None = Field(
        default=None,
        description="Content signature of the candidate selected in preview, used by commit.",
    )
    candidate_ids: list[str] | None = Field(
        default=None,
        description=(
            "Batch commit: IDs of several candidates from the same preview, installed together "
            "(all succeed or all are rolled back). Use instead of candidate_id/candidate_hash."
        ),
    )
    bundle_name: str | None = Field(
        default=None,
        description="Optional with candidate_ids: group the installed skills into a bundle with this name.",
    )

    @field_validator("source", mode="before")
    @classmethod
    def normalize_source(cls, value: object) -> object:
        """兼容将嵌套 object 错误编码成 JSON string 的模型/协议适配器。"""
        if not isinstance(value, str):
            return value
        if len(value) > 16_384:
            raise ValueError("source JSON string is too large")
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError as exc:
            raise ValueError("source must be a JSON object, not plain text") from exc
        if not isinstance(parsed, dict):
            raise ValueError("source JSON string must decode to an object")
        return parsed


def _service() -> SkillInstallService:
    return SkillInstallService(RustSecurityProxy(config.rust_security_url))


def install_claim(run_config: RunnableConfig | None) -> dict[str, str | None]:
    """提交时带给宿主的审批身份：确认门注入的 approval_id，加宿主 turn 表的索引。

    宿主 turn 表按父对话登记，子代理必须报 ``parent_thread_id``；turn 取 ``assistant_turn_id``，
    渠道轮次没有时回落到 stream_id（与宿主 `turn_registry` 一致）。
    """
    metadata = run_config.get("metadata") if isinstance(run_config, dict) else None
    metadata = metadata if isinstance(metadata, dict) else {}
    claim = metadata.get(SKILL_INSTALL_APPROVAL_METADATA_KEY)
    claim = claim if isinstance(claim, dict) else {}
    thread_id = claim.get("thread_id") or owner_thread_id(run_config)
    return {
        "approval_id": str(claim.get("approval_id") or "") or None,
        "thread_id": str(thread_id or current_thread_id.get() or "") or None,
        "turn_id": current_turn_id.get() or current_stream_id.get() or None,
    }


def _file_count(candidate: dict) -> int:
    # Host 预览会截断 files 列表，真实总数以 Host 下发的 file_count 为准；旧 Host 没有该字段时回退到列表长度。
    return int(candidate.get("file_count") or 0) or len(candidate.get("files") or [])


def _candidate_summary(cached: dict, candidate_id: str) -> dict:
    candidate = (
        next(
            (item for item in cached["candidates"] if item["candidate_id"] == candidate_id),
            None,
        )
        or {}
    )
    return {
        "id": candidate_id,
        "name": (candidate.get("metadata") or {}).get("name", ""),
        "file_count": _file_count(candidate),
        "risks": list(candidate.get("risks") or []),
    }


def _batch_approval(tool_input: dict, cached: dict) -> dict:
    """批量提交的审批汇总：逐个候选的名字 / 文件数 / 风险，加合计文件数与合集名。"""
    ids = [str(item) for item in tool_input.get("candidate_ids") or []]
    candidates = [_candidate_summary(cached, candidate_id) for candidate_id in ids]
    return {
        "action_name": tool_input.get("action_name", ""),
        "action": SKILL_INSTALL_ACTION_COMMIT,
        "risk_category": "skill_install",
        "source": cached["source"],
        "source_type": cached["source_type"],
        "source_trust": cached["source_trust"],
        "source_hash": cached["source_hash"][:12],
        "risks": list(cached["risks"]),
        "bundle_name": str(tool_input.get("bundle_name") or ""),
        "candidate_count": len(candidates),
        "total_file_count": sum(item["file_count"] for item in candidates),
        "candidates": candidates,
    }


def build_skill_install_approval_input(tool_input: dict) -> dict:
    """为 HITL 卡返回 Host preview 的可信摘要，不把一次性 token 下发到 UI。"""
    token = str(tool_input.get("preview_token") or "")
    cached = _PREVIEW_APPROVAL_CACHE.get(token)
    if cached and tool_input.get("candidate_ids"):
        return _batch_approval(tool_input, cached)
    if not cached:
        return {
            "action_name": tool_input.get("action_name", ""),
            "action": SKILL_INSTALL_ACTION_COMMIT,
            "candidate_id": tool_input.get("candidate_id", ""),
            "candidate_hash": str(tool_input.get("candidate_hash") or "")[:12],
            "preview": "Preview details are unavailable; reject and preview again.",
        }
    selected_id = str(tool_input.get("candidate_id") or "")
    candidate = next(
        (item for item in cached["candidates"] if item["candidate_id"] == selected_id),
        None,
    )
    if not candidate:
        candidate = {}
    files = candidate.get("files") or []
    return {
        "action_name": tool_input.get("action_name", ""),
        "action": SKILL_INSTALL_ACTION_COMMIT,
        "risk_category": "skill_install",
        "source": cached["source"],
        "source_type": cached["source_type"],
        "source_trust": cached["source_trust"],
        "source_hash": cached["source_hash"][:12],
        "candidate": {
            "id": selected_id,
            "name": (candidate.get("metadata") or {}).get("name", ""),
            "hash": str(candidate.get("candidate_hash") or "")[:12],
            "file_count": _file_count(candidate),
            "risks": [*cached["risks"], *(candidate.get("risks") or [])],
            "files": [{"path": item["path"], "size": item["size"]} for item in files[:_APPROVAL_MAX_FILES]],
        },
    }


class SkillInstallTool(BaseTool):
    name: str = SKILL_INSTALL_TOOL_NAME
    description: str = (
        "Preview and commit a Skill installation through the Host Security Gateway. "
        "Always call action='preview' first, show its candidates and risks, then use "
        "preview_token, candidate_id and candidate_hash for action='commit'. To install several "
        "candidates of one preview at once, pass candidate_ids (and optionally bundle_name) instead."
    )
    args_schema: type[BaseModel] = SkillInstallToolInput

    def _run(
        self,
        action_name: str,
        action: str,
        source: SkillInstallSource | None = None,
        preview_token: str | None = None,
        candidate_id: str | None = None,
        candidate_hash: str | None = None,
        candidate_ids: list[str] | None = None,
        bundle_name: str | None = None,
    ) -> str:
        return "Error: skill_install requires asynchronous execution."

    async def _arun(
        self,
        action_name: str,
        action: str,
        source: SkillInstallSource | None = None,
        preview_token: str | None = None,
        candidate_id: str | None = None,
        candidate_hash: str | None = None,
        candidate_ids: list[str] | None = None,
        bundle_name: str | None = None,
        config: RunnableConfig = None,  # type: ignore[assignment]
    ) -> str:
        try:
            return await self._dispatch(
                action, source, preview_token, candidate_id, candidate_hash, candidate_ids, bundle_name, config
            )
        except httpx.HTTPStatusError as error:
            receipt = rejection_receipt(error)
            if receipt is None:
                raise
            # 被审批门拒绝后票据已作废：丢掉缓存，重装必须重新 preview 让用户再看一遍。
            _PREVIEW_APPROVAL_CACHE.pop(preview_token or "", None)
            return receipt

    async def _dispatch(
        self,
        action: str,
        source: SkillInstallSource | None,
        preview_token: str | None,
        candidate_id: str | None,
        candidate_hash: str | None,
        candidate_ids: list[str] | None,
        bundle_name: str | None,
        run_config: RunnableConfig | None,
    ) -> str:
        service = _service()
        result: Any
        if action == SKILL_INSTALL_ACTION_PREVIEW:
            if not source:
                return "Error: source is required for skill_install preview."
            result = await service.preview(SkillInstallPreviewRequest(source=source))
            dumped = result.model_dump(mode="json")
            dumped["source"] = source.model_dump(mode="json")
            _PREVIEW_APPROVAL_CACHE[result.preview_token] = dumped
        elif action == SKILL_INSTALL_ACTION_COMMIT and candidate_ids:
            if not preview_token:
                return "Error: preview_token is required for skill_install batch commit."
            bundle = SkillBundleDraft(name=bundle_name.strip()) if bundle_name and bundle_name.strip() else None
            result = await service.commit_many(
                SkillInstallCommitManyRequest(
                    preview_token=preview_token,
                    candidate_ids=candidate_ids,
                    bundle=bundle,
                    **install_claim(run_config),
                )
            )
            _PREVIEW_APPROVAL_CACHE.pop(preview_token, None)
        elif action == SKILL_INSTALL_ACTION_COMMIT:
            if not preview_token or not candidate_id or not candidate_hash:
                return "Error: preview_token, candidate_id and candidate_hash are required for skill_install commit."
            result = await service.commit(
                SkillInstallCommitRequest(
                    preview_token=preview_token,
                    candidate_id=candidate_id,
                    candidate_hash=candidate_hash,
                    **install_claim(run_config),
                )
            )
            _PREVIEW_APPROVAL_CACHE.pop(preview_token, None)
        else:
            return f"Error: unknown skill_install action '{action}'."
        return json.dumps(result.model_dump(mode="json"), ensure_ascii=False)


ALL_SKILL_INSTALL_TOOLS = [SkillInstallTool()]
