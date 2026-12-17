"""上下文周期：system 的快照段在周期开始时生成，周期内复用。

一个周期从对话开始或一次压缩起算，到下一次压缩为止。Host 为每个对话存当前周期一行
（表 `thread_context_cycle`），本模块负责周期的数据形状与"是否该开新周期"的判断。

**锚点**是周期起点那条压缩摘要消息全文的指纹，新对话为空串。本轮历史的开头与库里
记的锚点不一致（刚压缩过，或含压缩的那一轮被撤回），就开新周期。规则见
`docs/prompt/用户消息Definition分段架构方案.md` §5.2。
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from http import HTTPStatus
from typing import Any
from uuid import uuid4

import httpx

from app.primitives.messages import BaseMessage, HumanMessage, SystemMessage

from .cache_metadata import fingerprint
from .compact_constants import SUMMARY_HANDOFF_PREFIX

logger = logging.getLogger(__name__)

#: 基线里记周期起点模式（`mode_profile`）的键。
MODE_PROFILE_KEY = "mode_profile"
#: 这几项与周期起点不同就开新周期：Complex 的任务说明书写在 system 里，图片能力决定看图工具用哪一套。
#: 其余几项（聊天/Agent、插件工作台开关）周期内变化写进 head 的 mode 键（方案 §8.2）。
CYCLE_DEFINING_FIELDS: tuple[str, ...] = ("harness", "model_supports_vision")


@dataclass(frozen=True, slots=True)
class ContextCycle:
    cycle_id: str
    anchor: str
    snapshot: str
    baseline: dict[str, Any] = field(default_factory=dict)
    started_at_ms: int = 0

    def to_payload(self) -> dict[str, Any]:
        return {
            "cycle_id": self.cycle_id,
            "anchor": self.anchor,
            "snapshot": self.snapshot,
            "baseline": dict(self.baseline),
            "started_at_ms": self.started_at_ms,
        }

    @classmethod
    def from_payload(cls, value: dict[str, Any] | None) -> ContextCycle | None:
        if not isinstance(value, dict) or not value.get("cycle_id") or not isinstance(value.get("snapshot"), str):
            return None
        baseline = value.get("baseline")
        return cls(
            cycle_id=str(value["cycle_id"]),
            anchor=str(value.get("anchor") or ""),
            snapshot=value["snapshot"],
            baseline=dict(baseline) if isinstance(baseline, dict) else {},
            started_at_ms=int(value.get("started_at_ms") or 0),
        )


def cycle_anchor(first_message: str | None) -> str:
    """历史第一条消息是压缩摘要时返回它的指纹，否则为空串。"""
    if isinstance(first_message, str) and first_message.startswith(SUMMARY_HANDOFF_PREFIX):
        return fingerprint(first_message)
    return ""


def message_anchor(messages: Sequence[BaseMessage]) -> str:
    """按要发出的消息算锚点：跳过 system 消息与远端场景说明，看第一条真正的历史消息。"""
    from app.agent.prompts.remote_surface import REMOTE_SURFACE_CONTEXT

    for message in messages:
        if isinstance(message, SystemMessage):
            continue
        if isinstance(message, HumanMessage) and message.content == REMOTE_SURFACE_CONTEXT:
            continue
        return cycle_anchor(message.content) if isinstance(message, HumanMessage) else ""
    return ""


def mode_profile(state: Mapping[str, Any]) -> dict[str, Any]:
    """决定 system 模式段与工具列表的几项；周期开始时记进基线，周期内按它生成 system 与工具列表。

    state 带了宿主能力时一并记下（完整四项）：它只用来冻结工具面，不进 `mode_signature`、不在
    `CYCLE_DEFINING_FIELDS` 里，周期内变化写进 head 的 mode 键。
    """
    from app.agent.services.host_capability_policy import HOST_CAPABILITIES_KEY, normalize
    from app.agent.services.mode_policy import resolve_mode

    profile: dict[str, Any] = {
        "chat_mode": resolve_mode(state.get("chat_mode")),
        "harness": bool(state.get("harness")),
        "plugin_studio_enabled": bool(state.get("plugin_studio_enabled")),
        "model_supports_vision": bool(state.get("model_supports_vision")),
        "mode_signature": str(state.get("mode_signature") or ""),
    }
    if HOST_CAPABILITIES_KEY in state:
        profile[HOST_CAPABILITIES_KEY] = normalize(state[HOST_CAPABILITIES_KEY])
    return profile


def cycle_mode_profile(cycle: ContextCycle | None) -> dict[str, Any] | None:
    profile = cycle.baseline.get(MODE_PROFILE_KEY) if cycle is not None else None
    return dict(profile) if isinstance(profile, dict) else None


def needs_new_cycle(stored: ContextCycle | None, anchor: str, profile: Mapping[str, Any] | None = None) -> bool:
    """锚点变了要开新周期；给了 *profile* 时，周期没记模式或 `CYCLE_DEFINING_FIELDS` 有变化也要开。"""
    if stored is None or stored.anchor != anchor:
        return True
    if profile is None:
        return False
    frozen = cycle_mode_profile(stored)
    return frozen is None or any(frozen.get(key) != profile.get(key) for key in CYCLE_DEFINING_FIELDS)


def frozen_mode_state(state: Mapping[str, Any]) -> dict[str, Any]:
    """把 state 的模式换成周期起点的模式；生成 system 与工具列表时用，执行层守门仍看当前模式。

    宿主能力同样换成周期起点的值。周期起点没记能力（接入前开的周期）而 state 带了时换成 None（按全部可用）：
    那时的工具列表没有按能力隐藏过任何工具。
    """
    from app.agent.services.host_capability_policy import HOST_CAPABILITIES_KEY

    profile = cycle_mode_profile(ContextCycle.from_payload(state.get("context_cycle")))
    if profile is None:
        return dict(state)
    frozen = {
        **state,
        "chat_mode": profile.get("chat_mode"),
        "plugin_studio_enabled": bool(profile.get("plugin_studio_enabled")),
    }
    if HOST_CAPABILITIES_KEY in profile or HOST_CAPABILITIES_KEY in state:
        frozen[HOST_CAPABILITIES_KEY] = profile.get(HOST_CAPABILITIES_KEY)
    return frozen


def start_cycle(*, anchor: str, snapshot: str, baseline: dict[str, Any] | None = None) -> ContextCycle:
    return ContextCycle(
        cycle_id=uuid4().hex,
        anchor=anchor,
        snapshot=snapshot,
        baseline=dict(baseline or {}),
        started_at_ms=int(time.time() * 1000),
    )


async def read_context_cycle_quietly(proxy: Any, thread_id: str) -> ContextCycle | None:
    """读 Host 上的当前周期；没有、读不到或 Host 不可用时返回 None。"""
    if not thread_id:
        return None
    try:
        return ContextCycle.from_payload(await proxy.read_context_cycle(thread_id))
    except Exception:
        logger.warning("Context cycle read failed for thread %s", thread_id, exc_info=True)
        return None


async def resolve_context_cycle(
    *,
    thread_id: str,
    messages: Sequence[BaseMessage],
    current: dict[str, Any] | None,
    build_snapshot: Callable[[], tuple[str, dict[str, Any]]],
    profile: Mapping[str, Any],
) -> ContextCycle | None:
    """返回本次请求所在的周期；需要开新周期时生成快照并写入 Host。

    *current* 是本轮 state 里已解析过的周期，没有时从 Host 读。*profile* 是当前的
    `mode_profile`，新周期记进基线。Host 不可用或对话不在库里时，新周期照常使用，
    只是不落库，下一轮会重新生成。
    """
    if not thread_id:
        return None
    from app.config import config
    from app.security_proxy import RustSecurityProxy

    proxy = RustSecurityProxy(config.rust_security_url)
    anchor = message_anchor(messages)
    stored = ContextCycle.from_payload(current) or await read_context_cycle_quietly(proxy, thread_id)
    if not needs_new_cycle(stored, anchor, profile):
        return stored
    snapshot, baseline = build_snapshot()
    cycle = start_cycle(anchor=anchor, snapshot=snapshot, baseline={**baseline, MODE_PROFILE_KEY: dict(profile)})
    try:
        await proxy.commit_context_cycle(
            thread_id=thread_id,
            expected_cycle_id=stored.cycle_id if stored is not None else "",
            cycle=cycle.to_payload(),
        )
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == HTTPStatus.CONFLICT:
            latest = await read_context_cycle_quietly(proxy, thread_id)
            if not needs_new_cycle(latest, anchor, profile):
                return latest
        logger.warning("Context cycle commit rejected for thread %s: %s", thread_id, exc)
    except Exception:
        logger.warning("Context cycle commit failed for thread %s", thread_id, exc_info=True)
    return cycle
