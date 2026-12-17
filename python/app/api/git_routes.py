"""AI 起草提交信息 / 合并请求描述（`/api/v1/git`）。

宿主已收集并截断 diff、过滤敏感文件（只给文件名），sidecar 不读仓库，只负责拼提示词并按
下发的模型经 desktopAgentBackend 生成；按该模型的正常调用计费。
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from app.agent.context.cache_boundary import (
    build_isolated_cache_decision,
    cache_decision_wire_fields,
)
from app.api import git_constants as gc
from app.api._envelope import ApiEnvelope, ApiError, ApiSuccess, err, ok
from app.credentials import CredentialLeaseError, dab_context
from app.llm.cloud_http import cloud_client
from app.llm.core.routing import chat_post
from app.llm.proxy.cache_ttl import with_prompt_cache_ttl
from app.llm.proxy.constants import THINKING_DISABLED
from app.primitives.messages import HumanMessage

router = APIRouter()


class ConventionExcerpt(BaseModel):
    source: str
    text: str


class CommitMessageRequest(BaseModel):
    kind: Literal["commit", "merge_request"]
    model_key: str = Field(min_length=1)
    ui_locale: str
    diff: str = ""
    names_only: list[str] = Field(default_factory=list)
    commits: list[str] = Field(default_factory=list)
    recent_subjects: list[str] = Field(default_factory=list)
    conventions: list[ConventionExcerpt] = Field(default_factory=list)
    truncated: bool = False


class CommitMessageResponse(BaseModel):
    message: str


def _cap(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit] + gc.TRUNCATED_MARKER


def _bullets(items: list[str]) -> str:
    return "\n".join(f"- {item}" for item in items[: gc.LIST_MAX_ITEMS])


def build_user_content(req: CommitMessageRequest) -> str:
    """把材料拼成一条用户消息；空的段落不出现。"""
    parts: list[str] = []
    if req.conventions:
        excerpts = "\n\n".join(f"### {c.source}\n{_cap(c.text, gc.CONVENTION_MAX_CHARS)}" for c in req.conventions)
        parts.append(f"{gc.SECTION_CONVENTIONS}\n{excerpts}")
    if req.recent_subjects:
        parts.append(f"{gc.SECTION_RECENT}\n{_bullets(req.recent_subjects)}")
    if req.commits:
        parts.append(f"{gc.SECTION_COMMITS}\n{_bullets(req.commits)}")
    if req.diff.strip():
        parts.append(f"{gc.SECTION_DIFF}\n{_cap(req.diff, gc.DIFF_MAX_CHARS)}")
    if req.names_only:
        parts.append(f"{gc.SECTION_NAMES_ONLY}\n{_bullets(req.names_only)}")
    if req.truncated:
        parts.append(gc.SECTION_TRUNCATED)
    return "\n\n".join(parts)


def _extract_text(data: Any) -> str:
    if not isinstance(data, dict):
        return ""
    choices = data.get("choices")
    if isinstance(choices, list) and choices and isinstance(choices[0], dict):
        message = choices[0].get("message")
        if isinstance(message, dict) and isinstance(message.get("content"), str):
            return message["content"]
    content = data.get("content")
    return content if isinstance(content, str) else ""


def _strip_fence(text: str) -> str:
    """模型偶尔仍会用代码块包裹整段；去掉外层围栏。"""
    lines = text.strip().splitlines()
    if len(lines) >= 2 and lines[0].startswith("```") and lines[-1].startswith("```"):
        lines = lines[1:-1]
    return "\n".join(lines).strip()


@router.post("/commit-message", response_model=ApiEnvelope(CommitMessageResponse))
async def suggest_commit_message(
    req: CommitMessageRequest,
) -> ApiSuccess[CommitMessageResponse] | ApiError:
    """按宿主下发的模型起草提交信息或合并请求描述。

    用途：状态栏提交面板 / 合并请求表单的「AI 起草」。
    参数：宿主处理过的 diff（或提交列表）、只给文件名的文件、风格参考、模型与界面语言。
    返回：`{message}`；材料为空或上游失败时返回错误信封。
    边界：不读仓库，不接触远端地址与凭据。
    """
    content = build_user_content(req)
    if not req.diff.strip() and not req.names_only and not req.commits:
        return err("没有可用于起草的改动")
    try:
        dab = await dab_context()
    except CredentialLeaseError as exc:
        return err(f"desktopAgentBackend credentials are unavailable: {exc}")

    is_commit = req.kind == gc.KIND_COMMIT
    template = gc.PROMPT_COMMIT if is_commit else gc.PROMPT_MERGE_REQUEST
    system = template.format(ui_locale=req.ui_locale)
    options = {
        "thinking": THINKING_DISABLED,
        "temperature": 0,
        "max_tokens": gc.COMMIT_MAX_TOKENS if is_commit else gc.MERGE_REQUEST_MAX_TOKENS,
    }
    decision = build_isolated_cache_decision(
        base_namespace=gc.CACHE_NAMESPACE,
        role=gc.REQUEST_ROLE,
        system_content=system,
        messages=[HumanMessage(content=content)],
        model_key=req.model_key,
        request_options=options,
    )
    payload = {
        "model_key": req.model_key,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": content},
        ],
        "params": options,
        **cache_decision_wire_fields(decision, purpose=gc.REQUEST_ROLE),
    }
    payload["extra"] = with_prompt_cache_ttl(payload["extra"], req.model_key)
    try:
        async with cloud_client(timeout=gc.SUGGEST_TIMEOUT_SEC) as client:
            resp = await chat_post(client, dab, payload)
        if resp.status_code < 200 or resp.status_code >= 300:
            return err(f"commit message generation failed: HTTP {resp.status_code}")
        message = _strip_fence(_extract_text(resp.json()))
    except Exception as exc:
        return err(f"commit message generation failed: {exc}")
    if not message:
        return err("模型没有返回内容")
    return ok(CommitMessageResponse(message=message))
