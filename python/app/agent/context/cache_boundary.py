"""Unified prompt-cache boundary snapshots, decisions, and context binding."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from enum import StrEnum
from typing import Any

from app.llm.proxy.context import (
    current_cache_epoch,
    current_context_meta,
    current_conversation_id,
    current_request_purpose,
)
from app.llm.proxy.serialization import _messages_to_dicts
from app.primitives.messages import BaseMessage
from app.primitives.tools import BaseTool

from .cache_boundary_log import log_boundary_decision
from .cache_metadata import fingerprint, sort_tools, tool_shape


def _non_negative_int(value: object) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError, OverflowError):
        return 0


class BoundaryReason(StrEnum):
    SYSTEM_CHANGED = "system_changed"
    TOOLS_CHANGED = "tools_changed"
    HISTORY_REWRITTEN = "history_rewritten"
    HISTORY_PREFIX_DRIFT = "history_prefix_drift"
    CACHE_CONFLICT_REBASE = "cache_conflict_rebase"
    MODEL_CHANGED = "model_changed"
    REQUEST_OPTIONS_CHANGED = "request_options_changed"
    SCOPE_CHANGED = "scope_changed"
    INSTRUCTIONS_CHANGED = "instructions_changed"
    MODE_CHANGED = "mode_changed"
    LEGACY_STRUCTURE_CHANGED = "legacy_structure_changed"
    PREFLIGHT = "preflight"


@dataclass(frozen=True, slots=True)
class CacheSnapshot:
    system_fingerprint: str
    tools_fingerprint: str
    history_prefix_fingerprint: str
    model_fingerprint: str
    request_options_fingerprint: str
    scope_fingerprint: str
    instruction_snapshot_fingerprint: str
    mode_signature: str
    structure_fingerprint: str
    model_config_fingerprint: str = ""
    message_count: int = 0
    tool_round_count: int = 0
    skill_system_chars: int = 0
    skill_tool_message_chars: int = 0
    duplicate_skill_count: int = 0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, value: dict[str, Any] | None) -> CacheSnapshot | None:
        if not isinstance(value, dict):
            return None
        required = {
            "system_fingerprint",
            "tools_fingerprint",
            "history_prefix_fingerprint",
            "model_fingerprint",
            "request_options_fingerprint",
            "scope_fingerprint",
            "instruction_snapshot_fingerprint",
            "mode_signature",
            "structure_fingerprint",
        }
        if not required.issubset(value):
            return None
        return cls(
            system_fingerprint=str(value["system_fingerprint"]),
            tools_fingerprint=str(value["tools_fingerprint"]),
            history_prefix_fingerprint=str(value["history_prefix_fingerprint"]),
            model_fingerprint=str(value["model_fingerprint"]),
            request_options_fingerprint=str(value["request_options_fingerprint"]),
            scope_fingerprint=str(value["scope_fingerprint"]),
            instruction_snapshot_fingerprint=str(value["instruction_snapshot_fingerprint"]),
            mode_signature=str(value["mode_signature"]),
            structure_fingerprint=str(value["structure_fingerprint"]),
            model_config_fingerprint=str(value.get("model_config_fingerprint") or ""),
            message_count=_non_negative_int(value.get("message_count")),
            tool_round_count=_non_negative_int(value.get("tool_round_count")),
            skill_system_chars=_non_negative_int(value.get("skill_system_chars")),
            skill_tool_message_chars=_non_negative_int(value.get("skill_tool_message_chars")),
            duplicate_skill_count=_non_negative_int(value.get("duplicate_skill_count")),
        )

    def context_meta(self, *, compacted: bool = False, role: str = "") -> dict[str, Any]:
        meta: dict[str, Any] = {
            **self.to_dict(),
            "compacted": bool(compacted),
        }
        if role:
            meta["request_role"] = role
        return meta


@dataclass(frozen=True, slots=True)
class CacheDecision:
    namespace: str
    previous_epoch: int
    final_epoch: int
    boundary_changed: bool
    epoch_incremented: bool
    boundary_reasons: tuple[str, ...]
    cache_snapshot: CacheSnapshot
    context_meta: dict[str, Any]


def instruction_snapshot_fingerprint(
    *,
    project_instructions_fingerprint: str = "",
    global_memory: str = "",
) -> str:
    """``global_memory`` 是注入 system 的整段长期记忆正文（两个范围合在一起）。"""
    return fingerprint(
        {
            "project_instructions": project_instructions_fingerprint,
            "global_memory": fingerprint(global_memory),
        }
    )


def build_cache_snapshot(
    *,
    system_content: str,
    tools: list[BaseTool],
    messages: list[BaseMessage],
    model_key: str,
    request_options: dict[str, Any] | None = None,
    scope_fingerprint: str = "",
    instruction_fingerprint: str = "",
    mode_signature: str = "",
    model_config_fingerprint: str = "",
    structure_extras: dict[str, Any] | None = None,
    skill_system_chars: int = 0,
    skill_tool_message_chars: int = 0,
    duplicate_skill_count: int = 0,
) -> CacheSnapshot:
    sorted_tools = sort_tools(tools)
    system_fp = fingerprint(system_content)
    tools_fp = fingerprint([tool_shape(tool) for tool in sorted_tools])
    model_fp = fingerprint({"model_key": model_key})
    options_fp = fingerprint(request_options or {})
    structure_fp = fingerprint(
        {
            "system_fingerprint": system_fp,
            "tools_fingerprint": tools_fp,
            "model_fingerprint": model_fp,
            "request_options_fingerprint": options_fp,
            "scope_fingerprint": scope_fingerprint,
            "instruction_snapshot_fingerprint": instruction_fingerprint,
            "mode_signature": mode_signature,
            "extras": structure_extras or {},
        }
    )
    return CacheSnapshot(
        system_fingerprint=system_fp,
        tools_fingerprint=tools_fp,
        history_prefix_fingerprint=fingerprint(_messages_to_dicts(messages)),
        model_fingerprint=model_fp,
        request_options_fingerprint=options_fp,
        scope_fingerprint=scope_fingerprint,
        instruction_snapshot_fingerprint=instruction_fingerprint,
        mode_signature=mode_signature,
        structure_fingerprint=structure_fp,
        model_config_fingerprint=model_config_fingerprint,
        message_count=len(messages),
        tool_round_count=sum(1 for message in messages if getattr(message, "type", "") == "tool"),
        skill_system_chars=_non_negative_int(skill_system_chars),
        skill_tool_message_chars=_non_negative_int(skill_tool_message_chars),
        duplicate_skill_count=_non_negative_int(duplicate_skill_count),
    )


def history_prefix_drifted(
    previous_snapshot: CacheSnapshot | dict[str, Any] | None,
    messages: list[BaseMessage],
) -> bool:
    """已登记过的那段历史必须原样出现在本次请求的开头。

    同一 `conversation_id + cache_epoch` 下改写历史前缀，DAB 会按
    `cache_prefix_drift` 返回 409。前端从 segment 重建历史、编辑重发、微压缩
    都可能悄悄改掉已经发出去的那一段，而这些改动既不动结构指纹也不带显式
    `history_boundary` 标记。这里按上次快照的消息条数重算前缀指纹与已登记值
    比对，对不上就交给 coordinator 当作历史重写推进 epoch——宁可多切一次缓存，
    也不能带着漂移的前缀发出去。
    """
    previous = (
        previous_snapshot
        if isinstance(previous_snapshot, CacheSnapshot)
        else CacheSnapshot.from_dict(previous_snapshot)
    )
    if previous is None or previous.message_count <= 0 or not previous.history_prefix_fingerprint:
        return False
    if len(messages) < previous.message_count:
        return True
    return fingerprint(_messages_to_dicts(messages[: previous.message_count])) != previous.history_prefix_fingerprint


def rebase_cache_decision(decision: CacheDecision, *, final_epoch: int | None = None) -> CacheDecision:
    """把被上游判为前缀冲突的这一次请求挪到新 epoch 原样重发，payload 一个字节都不改。

    本地前缀校验看不见 DAB 已登记的前缀：同一个 epoch 重发只会一直 409。默认前进一格；
    *final_epoch* 由调用方按 DAB 的 next_free_epoch 与进程内已知最大值算出（见
    ``cache_epoch_ledger.rebase_target_epoch``），只会把目标往上推，绝不低于本地 + 1。
    """
    reasons = tuple(dict.fromkeys([*decision.boundary_reasons, BoundaryReason.CACHE_CONFLICT_REBASE.value]))
    context_meta = dict(decision.context_meta)
    context_meta["cache_boundary_reasons"] = list(reasons)
    return CacheDecision(
        namespace=decision.namespace,
        previous_epoch=decision.final_epoch,
        final_epoch=max(decision.final_epoch + 1, final_epoch or 0),
        boundary_changed=True,
        epoch_incremented=True,
        boundary_reasons=reasons,
        cache_snapshot=decision.cache_snapshot,
        context_meta=context_meta,
    )


def cache_namespace_fingerprint(snapshot: CacheSnapshot) -> str:
    """Full child-call identity when its epoch/snapshot are not persisted."""
    return fingerprint(snapshot.to_dict())


def build_isolated_cache_decision(
    *,
    base_namespace: str,
    role: str,
    system_content: str,
    messages: list[BaseMessage],
    model_key: str,
    request_options: dict[str, Any] | None = None,
) -> CacheDecision:
    """Build a restart-safe one-shot decision for non-persisted auxiliary calls."""
    snapshot = build_cache_snapshot(
        system_content=system_content,
        tools=[],
        messages=messages,
        model_key=model_key,
        request_options=request_options or {},
        scope_fingerprint=fingerprint({"role": role}),
        instruction_fingerprint=instruction_snapshot_fingerprint(),
        mode_signature=role,
    )
    namespace = f"{base_namespace}:cache:{cache_namespace_fingerprint(snapshot)[7:]}"
    return cache_boundary_coordinator.decide(
        namespace=namespace,
        current_epoch=1,
        previous_snapshot=None,
        current_snapshot=snapshot,
        role=role,
    )


def cache_decision_wire_fields(
    decision: CacheDecision,
    *,
    purpose: str,
) -> dict[str, Any]:
    """Metadata for legacy direct HTTP DAB clients that cannot use ContextVar."""
    return {
        "conversation_id": decision.namespace,
        "cache_epoch": decision.final_epoch,
        "context_meta": decision.context_meta,
        "extra": {"purpose": purpose},
    }


class CacheBoundaryCoordinator:
    """Pure decision engine; it never reads files, builds prompts, or calls an LLM."""

    _FIELDS: tuple[tuple[str, BoundaryReason], ...] = (
        ("system_fingerprint", BoundaryReason.SYSTEM_CHANGED),
        ("tools_fingerprint", BoundaryReason.TOOLS_CHANGED),
        ("model_fingerprint", BoundaryReason.MODEL_CHANGED),
        ("request_options_fingerprint", BoundaryReason.REQUEST_OPTIONS_CHANGED),
        ("scope_fingerprint", BoundaryReason.SCOPE_CHANGED),
        ("instruction_snapshot_fingerprint", BoundaryReason.INSTRUCTIONS_CHANGED),
        ("mode_signature", BoundaryReason.MODE_CHANGED),
    )

    @staticmethod
    def preflight_epoch(current_epoch: int, boundary_reasons: list[str] | tuple[str, ...]) -> int:
        """Apply one coalesced request boundary before the final wire snapshot exists."""
        return max(1, int(current_epoch)) + int(bool(boundary_reasons))

    def decide(
        self,
        *,
        namespace: str,
        current_epoch: int,
        previous_snapshot: CacheSnapshot | dict[str, Any] | None,
        current_snapshot: CacheSnapshot,
        previous_structure_fingerprint: str = "",
        preflight_reasons: list[str] | tuple[str, ...] | None = None,
        preflight_already_applied: bool = False,
        history_rewritten: bool = False,
        history_prefix_drift: bool = False,
        compacted: bool = False,
        role: str = "",
    ) -> CacheDecision:
        previous = (
            previous_snapshot
            if isinstance(previous_snapshot, CacheSnapshot)
            else CacheSnapshot.from_dict(previous_snapshot)
        )
        reasons: list[str] = []
        if previous is not None:
            for field, reason in self._FIELDS:
                if getattr(previous, field) != getattr(current_snapshot, field):
                    reasons.append(reason.value)
        elif previous_structure_fingerprint and (
            previous_structure_fingerprint != current_snapshot.structure_fingerprint
        ):
            reasons.append(BoundaryReason.LEGACY_STRUCTURE_CHANGED.value)
        if history_rewritten:
            reasons.append(BoundaryReason.HISTORY_REWRITTEN.value)
        # 与 history_rewritten 分开记：前者是我们主动重写（压缩/撤回/重发），
        # 后者是已发送过的前缀被悄悄改掉，跨仓定位 409 时要能一眼分清。
        if history_prefix_drift:
            reasons.append(BoundaryReason.HISTORY_PREFIX_DRIFT.value)
        for reason in preflight_reasons or ():
            normalized = str(reason or BoundaryReason.PREFLIGHT.value)
            if normalized not in reasons:
                reasons.append(normalized)
        reasons = list(dict.fromkeys(reasons))
        boundary_changed = bool(reasons)
        base_epoch = max(1, int(current_epoch))
        incremented = boundary_changed and not preflight_already_applied
        final_epoch = base_epoch + int(incremented)
        persisted_epoch = max(1, base_epoch - 1) if boundary_changed and preflight_already_applied else base_epoch
        context_meta = current_snapshot.context_meta(compacted=compacted, role=role)
        context_meta["cache_boundary_reasons"] = reasons
        decision = CacheDecision(
            namespace=namespace,
            previous_epoch=persisted_epoch,
            final_epoch=final_epoch,
            boundary_changed=boundary_changed,
            epoch_incremented=incremented,
            boundary_reasons=tuple(reasons),
            cache_snapshot=current_snapshot,
            context_meta=context_meta,
        )
        log_boundary_decision(decision, previous, previous_structure_fingerprint)
        return decision


@contextmanager
def bind_cache_decision(
    decision: CacheDecision,
    *,
    purpose: str | None = None,
) -> Iterator[None]:
    """The only production binder for per-call epoch/context metadata."""
    conversation_token = current_conversation_id.set(decision.namespace)
    epoch_token = current_cache_epoch.set(decision.final_epoch)
    meta_token = current_context_meta.set(decision.context_meta)
    purpose_token = current_request_purpose.set(purpose) if purpose is not None else None
    try:
        yield
    finally:
        if purpose_token is not None:
            current_request_purpose.reset(purpose_token)
        current_context_meta.reset(meta_token)
        current_cache_epoch.reset(epoch_token)
        current_conversation_id.reset(conversation_token)


cache_boundary_coordinator = CacheBoundaryCoordinator()
