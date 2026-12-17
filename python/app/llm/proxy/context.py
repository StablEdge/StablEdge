"""LLM proxy 的 conversation 上下文 ContextVar。

`agent_routes.stream_routes.stream_message` 在请求开始时调用
`current_conversation_id.set(thread_id)`，后续 `BackendProxyChatModel`
在子任务里取这个值塞进 payload 的 `conversation_id` 字段；后端用它做对
话历史归属（kpis、debug 关联），桌面端不感知。
"""

from __future__ import annotations

import contextvars
import hashlib
import json
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

current_conversation_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "current_conversation_id",
    default=None,
)

current_quota_request_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "current_quota_request_id",
    default=None,
)


# DAB 用 `sha256(attempt_id)[:16] + sha256(payload)` 派生 `Idempotency-Key`；网关对
# 流式请求同 key 再来一律 409 `IDEMPOTENCY_STREAM_NOT_REPLAYABLE`，**不管原请求是否
# 派发 / 是否失败**。所以 `attempt_id` 不能再等于按回合固定的 `quota_request_id`
# （那会让 `ainvoke_with_retry` 的原样重发必得 409、重试机制在流式场景下从未成功过），
# 而必须对每一次**实际发出的请求**唯一：`f"{quota_request_id}:{seq}"`。
#
# 唯一允许沿用上一次 `attempt_id` 的情形是 `httpx.ConnectError` / `httpx.ConnectTimeout`
# ——一个字节都没到 DAB，网关侧不存在这把 key。为此按 payload 指纹记录"尚未到达后端"
# 的 attempt：同一 payload 再次组包时若上一次未到达就沿用，否则递增。指纹键让并发的
# 不同请求（子 agent / harness 辅助节点）互不干扰。
#
# 追踪器是可变容器：请求入口置一次，LLM 流在子任务里写同一对象（asyncio 子上下文只复制
# 引用），与 `current_skill_catalog_hint` 同一手法——若用纯 int ContextVar，子任务里的
# `+1` 对父任务不可见，下一次重试会再次得到相同的 attempt_id。
ATTEMPT_ID_MAX_LEN = 128


@dataclass
class AttemptTracker:
    seq: int = 0
    pending: dict[str, str] = field(default_factory=dict)

    def acquire(self, quota_request_id: str, fingerprint: str) -> str:
        reused = self.pending.get(fingerprint)
        if reused is not None:
            return reused
        self.seq += 1
        attempt_id = _compose_attempt_id(quota_request_id, str(self.seq))
        self.pending[fingerprint] = attempt_id
        return attempt_id

    def finish(self, fingerprint: str, *, reached_backend: bool) -> None:
        if reached_backend:
            self.pending.pop(fingerprint, None)


current_attempt_tracker: contextvars.ContextVar[AttemptTracker | None] = contextvars.ContextVar(
    "current_attempt_tracker",
    default=None,
)


def _compose_attempt_id(quota_request_id: str, suffix: str) -> str:
    # DAB 限制 attempt_id ≤128 字符；quota_request_id 由 Host 校验为 UUID（36 字符），
    # 这里只是兜底截断，不会在正常路径触发。
    budget = ATTEMPT_ID_MAX_LEN - len(suffix) - 1
    return f"{quota_request_id[:budget]}:{suffix}"


def payload_fingerprint(payload: dict[str, Any]) -> str:
    """请求体（不含 attempt_id）的稳定指纹，用作"未到达后端可沿用"的键。"""
    body = {k: v for k, v in payload.items() if k != "attempt_id"}
    raw = json.dumps(body, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def acquire_attempt_id(quota_request_id: str, fingerprint: str) -> str:
    """为一次实际请求取 attempt_id。

    没有安装追踪器（旧同步路径 / 单测直接调 `_build_request_payload`）时退化为
    "每次都换"：随机后缀保证绝不与上一次相同——"总是换"是安全默认，"沿用"只是
    ConnectError 场景下的优化。
    """
    tracker = current_attempt_tracker.get()
    if tracker is None:
        return _compose_attempt_id(quota_request_id, uuid.uuid4().hex[:12])
    return tracker.acquire(quota_request_id, fingerprint)


def finish_attempt(fingerprint: str, *, reached_backend: bool) -> None:
    """请求结束时登记结果：到达过后端的 attempt 不得再被沿用。"""
    tracker = current_attempt_tracker.get()
    if tracker is not None:
        tracker.finish(fingerprint, reached_backend=reached_backend)


current_usage_segment_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "current_usage_segment_id",
    default=None,
)

current_mode_signature: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "current_mode_signature",
    default=None,
)

current_cache_epoch: contextvars.ContextVar[int] = contextvars.ContextVar(
    "current_cache_epoch",
    default=1,
)

current_context_meta: contextvars.ContextVar[dict[str, object] | None] = contextvars.ContextVar(
    "current_context_meta",
    default=None,
)

current_cache_metadata_capability: contextvars.ContextVar[bool] = contextvars.ContextVar(
    "current_cache_metadata_capability",
    default=False,
)


@dataclass(frozen=True)
class CacheAffinityBinding:
    """`owner_conversation_id` 的请求改用 `(conversation_id, cache_epoch)` 派生 provider 缓存键。

    绑定到具体会话：子 worker 换了 conversation namespace 后自动不再命中，
    不会把父会话的亲和键泄给前缀不同的子请求。
    """

    owner_conversation_id: str
    conversation_id: str
    cache_epoch: int


current_cache_affinity: contextvars.ContextVar[CacheAffinityBinding | None] = contextvars.ContextVar(
    "current_cache_affinity",
    default=None,
)


def wire_cache_affinity() -> dict[str, object] | None:
    """本次 LLM 调用应携带的 DAB `cache_affinity`；仅在请求方仍处于继承的 epoch 1 时生效。"""
    binding = current_cache_affinity.get()
    if binding is None or binding.owner_conversation_id != current_conversation_id.get():
        return None
    if int(current_cache_epoch.get()) != 1:
        return None
    return {"conversation_id": binding.conversation_id, "cache_epoch": binding.cache_epoch}


REQUEST_PURPOSE_COMPACTION_SUMMARY = "compaction_summary"
REQUEST_PURPOSE_FORK_SKILL = "fork_skill"
REQUEST_PURPOSE_SUBAGENT = "subagent"

current_request_purpose: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "current_request_purpose",
    default=None,
)

# DAB `done.skill_catalog_revision`（api/03）在请求入口置一个可变容器；LLM 流在子任务里
# 写入同一容器对象（子上下文只复制引用），请求收尾时读出最大值随 sidecar 自己的 `done`
# 事件透传给 Host，前端据此触发企业目录同步。
current_skill_catalog_hint: contextvars.ContextVar[dict[str, int] | None] = contextvars.ContextVar(
    "current_skill_catalog_hint",
    default=None,
)


def note_skill_catalog_revision(value: object) -> None:
    holder = current_skill_catalog_hint.get()
    if holder is None or isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return
    holder["revision"] = max(holder.get("revision", 0), value)


def peek_skill_catalog_revision() -> int | None:
    holder = current_skill_catalog_hint.get()
    if not holder:
        return None
    return holder.get("revision")


# DAB unified 模式下 done / error 帧带 `revisions: {domain: int}`；与旧字段共用同一请求级
# 容器，按域分键存（前缀隔开，避免与旧字段的 "revision" 键冲突），每域只保留最大值。
_REVISIONS_KEY_PREFIX = "domain:"


def note_revisions(value: object) -> None:
    holder = current_skill_catalog_hint.get()
    if holder is None or not isinstance(value, dict):
        return
    for domain, revision in value.items():
        if not isinstance(domain, str) or not domain:
            continue
        if isinstance(revision, bool) or not isinstance(revision, int) or revision <= 0:
            continue
        key = _REVISIONS_KEY_PREFIX + domain
        holder[key] = max(holder.get(key, 0), revision)


def peek_revisions() -> dict[str, int]:
    holder = current_skill_catalog_hint.get()
    if not holder:
        return {}
    return {
        key[len(_REVISIONS_KEY_PREFIX) :]: value
        for key, value in holder.items()
        if key.startswith(_REVISIONS_KEY_PREFIX)
    }


@dataclass(frozen=True)
class LLMRequestContextTokens:
    conversation_id: contextvars.Token
    quota_request_id: contextvars.Token
    usage_segment_id: contextvars.Token
    mode_signature: contextvars.Token
    cache_epoch: contextvars.Token
    context_meta: contextvars.Token
    capability: contextvars.Token
    request_purpose: contextvars.Token
    skill_catalog_hint: contextvars.Token
    attempt_tracker: contextvars.Token
    cache_affinity: contextvars.Token


def set_llm_request_context(
    *,
    conversation_id: str,
    quota_request_id: str | None,
    usage_segment_id: str | None = None,
    mode_signature: str | None = None,
    cache_epoch: int,
    capability: bool,
    cache_affinity: tuple[str, int] | None = None,
) -> LLMRequestContextTokens:
    affinity = (
        CacheAffinityBinding(conversation_id, cache_affinity[0], max(1, int(cache_affinity[1])))
        if cache_affinity
        else None
    )
    return LLMRequestContextTokens(
        cache_affinity=current_cache_affinity.set(affinity),
        conversation_id=current_conversation_id.set(conversation_id),
        quota_request_id=current_quota_request_id.set(quota_request_id),
        usage_segment_id=current_usage_segment_id.set(usage_segment_id),
        mode_signature=current_mode_signature.set(mode_signature),
        cache_epoch=current_cache_epoch.set(max(1, int(cache_epoch))),
        context_meta=current_context_meta.set(None),
        capability=current_cache_metadata_capability.set(bool(capability)),
        request_purpose=current_request_purpose.set(None),
        skill_catalog_hint=current_skill_catalog_hint.set({}),
        attempt_tracker=current_attempt_tracker.set(AttemptTracker()),
    )


def reset_llm_request_context(tokens: LLMRequestContextTokens) -> None:
    current_cache_affinity.reset(tokens.cache_affinity)
    current_attempt_tracker.reset(tokens.attempt_tracker)
    current_skill_catalog_hint.reset(tokens.skill_catalog_hint)
    current_request_purpose.reset(tokens.request_purpose)
    current_cache_metadata_capability.reset(tokens.capability)
    current_context_meta.reset(tokens.context_meta)
    current_cache_epoch.reset(tokens.cache_epoch)
    current_mode_signature.reset(tokens.mode_signature)
    current_usage_segment_id.reset(tokens.usage_segment_id)
    current_quota_request_id.reset(tokens.quota_request_id)
    current_conversation_id.reset(tokens.conversation_id)


def child_conversation_id(parent_id: str | None, kind: str, worker_id: str) -> str:
    """Build a stable namespace for one isolated child worker."""
    parent = parent_id or "conversation"
    return f"{parent}:{kind}:{worker_id}"


@contextmanager
def isolated_llm_child_context(
    *,
    kind: str,
    worker_id: str,
    purpose: str,
    cache_epoch: int = 1,
) -> Iterator[str]:
    """Isolate child LLM cache metadata while retaining the parent's quota ID.

    ContextVar values are task-local under asyncio.  Tokens are still reset
    explicitly so exceptions and cancellation cannot leak child state into the
    parent task after the child graph exits.

    `current_attempt_tracker` 故意**不**替换：子 worker 与父级共用同一个 `quota_request_id`，
    attempt_id 的序号必须在整回合内全局唯一（DAB 还用它派生用量事件 key），所以要共用
    同一个计数器；并发的不同请求靠 payload 指纹互不干扰。
    """
    conversation_id = child_conversation_id(
        current_conversation_id.get(),
        kind,
        worker_id,
    )
    conversation_token = current_conversation_id.set(conversation_id)
    # `cache_epoch` remains in the signature for wire compatibility. Per-call
    # epoch/meta are installed only by CacheBoundaryCoordinator's binder.
    _ = cache_epoch
    capability_token = current_cache_metadata_capability.set(bool(current_cache_metadata_capability.get()))
    purpose_token = current_request_purpose.set(purpose)
    try:
        yield conversation_id
    finally:
        current_request_purpose.reset(purpose_token)
        current_cache_metadata_capability.reset(capability_token)
        current_conversation_id.reset(conversation_token)
