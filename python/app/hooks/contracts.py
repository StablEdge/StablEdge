"""Typed contracts for the independent Hook runtime."""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

HOOK_TEXT_MAX_CHARS = 1000
HOOK_ITEMS_MAX = 12


class HookEventKind(StrEnum):
    AGENT_BOOTSTRAP = "agent.bootstrap"
    SESSION_FINALIZED = "session.finalized"


class HookToolResult(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    tool_name: str = Field(max_length=120)
    output: str = Field(max_length=HOOK_TEXT_MAX_CHARS)
    success: bool


class HookEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: HookEventKind
    thread_id: str = Field(max_length=256)
    user_messages: Annotated[tuple[str, ...], Field(max_length=HOOK_ITEMS_MAX)] = ()
    tool_results: Annotated[tuple[HookToolResult, ...], Field(max_length=48)] = ()
    terminal_reason: str = Field(default="", max_length=120)


class ContextPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    type: Literal["context_patch"] = "context_patch"
    content: str = Field(min_length=1, max_length=4000)


class EvidenceItem(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    category: str = Field(min_length=1, max_length=80)
    text: str = Field(min_length=1, max_length=HOOK_TEXT_MAX_CHARS)


class EvidenceCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    type: Literal["evidence_candidate"] = "evidence_candidate"
    kind: str = Field(min_length=1, max_length=120)
    items: Annotated[
        tuple[EvidenceItem, ...],
        Field(min_length=1, max_length=36),
    ]


class AuditRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    type: Literal["audit_record"] = "audit_record"
    code: str = Field(min_length=1, max_length=120)


class NoOp(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    type: Literal["no_op"] = "no_op"


HookResult = ContextPatch | EvidenceCandidate | AuditRecord | NoOp


class HookRunRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    hook_id: str
    event: HookEventKind
    result_code: str
    duration_ms: int = Field(ge=0)
    payload_hash: str = Field(default="", max_length=64)
