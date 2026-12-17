"""Independent Hook registry; it does not depend on Skill metadata."""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from enum import StrEnum

from app.hooks.contracts import HookEvent, HookEventKind, HookResult

HookHandler = Callable[[HookEvent], Awaitable[tuple[HookResult, ...]]]
_HOOK_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,119}$")
_FINGERPRINT_RE = re.compile(r"^[0-9a-f]{64}$")


class HookSource(StrEnum):
    BUILTIN = "builtin"
    PLUGIN = "plugin"
    USER = "user"
    WORKSPACE = "workspace"


@dataclass(frozen=True, slots=True)
class HookManifest:
    hook_id: str
    version: str
    events: tuple[HookEventKind, ...]
    priority: int = 0
    source: HookSource = HookSource.BUILTIN
    fingerprint: str = "0" * 64
    permissions: tuple[str, ...] = ()
    # companion 关系：本 Hook 随哪些 Skill 一起分发。只是关系事实，不参与启用判定；
    # 安装 / 启用 / 禁用 / 卸载 Skill 都不改变本 Hook 的 enabled。
    companion_skills: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if not _HOOK_ID_RE.fullmatch(self.hook_id):
            raise ValueError("invalid Hook ID")
        if not self.version.strip():
            raise ValueError("Hook version is required")
        if not self.events:
            raise ValueError("Hook must subscribe to at least one event")
        if not _FINGERPRINT_RE.fullmatch(self.fingerprint):
            raise ValueError("invalid Hook fingerprint")
        if self.permissions:
            raise ValueError("v1 Hook handlers must declare no permissions")
        if any(not name.strip() for name in self.companion_skills):
            raise ValueError("companion_skills entries must be non-empty")

    @property
    def is_companion(self) -> bool:
        return bool(self.companion_skills)


@dataclass(frozen=True, slots=True)
class RegisteredHook:
    manifest: HookManifest
    handler: HookHandler
    enabled: bool = False


class HookRegistry:
    def __init__(self) -> None:
        self._hooks: dict[str, RegisteredHook] = {}
        self._runtime_enabled = True

    def register(self, hook: RegisteredHook) -> None:
        # companion Hook 只接关系：注册（安装）时一律落为 disabled，启用必须走独立的 `toggle`。
        # 只有随应用发布的 builtin 允许带着配置开关的初始 enabled 进来。
        if hook.manifest.is_companion or hook.manifest.source is not HookSource.BUILTIN:
            existing = self._hooks.get(hook.manifest.hook_id)
            enabled = existing.enabled if existing is not None else False
            hook = RegisteredHook(manifest=hook.manifest, handler=hook.handler, enabled=enabled)
        self._hooks[hook.manifest.hook_id] = hook

    def companions_of(self, skill_name: str) -> tuple[RegisteredHook, ...]:
        wanted = skill_name.strip().lower()
        return tuple(
            hook
            for hook in self._hooks.values()
            if any(name.strip().lower() == wanted for name in hook.manifest.companion_skills)
        )

    def unregister(self, hook_id: str) -> None:
        self._hooks.pop(hook_id, None)

    def set_runtime_enabled(self, enabled: bool) -> None:
        self._runtime_enabled = enabled

    def replace_all(self, hooks: tuple[RegisteredHook, ...]) -> None:
        replacement = {hook.manifest.hook_id: hook for hook in hooks}
        self._hooks = replacement

    def toggle(self, hook_id: str, enabled: bool) -> None:
        current = self._hooks.get(hook_id)
        if current is None:
            return
        self._hooks[hook_id] = RegisteredHook(
            manifest=current.manifest,
            handler=current.handler,
            enabled=enabled,
        )

    def for_event(self, event: HookEventKind) -> tuple[RegisteredHook, ...]:
        if not self._runtime_enabled:
            return ()
        matches = [hook for hook in self._hooks.values() if hook.enabled and event in hook.manifest.events]
        return tuple(
            sorted(
                matches,
                key=lambda hook: (
                    hook.manifest.priority,
                    hook.manifest.hook_id,
                ),
            )
        )

    def list_all(self) -> tuple[RegisteredHook, ...]:
        return tuple(self._hooks.values())

    def snapshot(self) -> tuple[RegisteredHook, ...]:
        return tuple(self._hooks.values())


_shared_registry: HookRegistry | None = None


def get_shared_hook_registry() -> HookRegistry:
    global _shared_registry
    if _shared_registry is None:
        from app.config import config
        from app.hooks.self_improvement import create_self_improvement_hook

        _shared_registry = HookRegistry()
        hook = create_self_improvement_hook()
        _shared_registry.register(
            RegisteredHook(
                manifest=hook.manifest,
                handler=hook.handler,
                enabled=config.self_improvement_hook_enabled,
            )
        )
        _shared_registry.set_runtime_enabled(config.hook_runtime_enabled)
    return _shared_registry
