"""Stable event entry point for the independent Hook runtime."""

from __future__ import annotations

from app.hooks.contracts import HookEvent
from app.hooks.dispatcher import HookDispatchResult, dispatch_hook_event
from app.hooks.registry import HookRegistry, get_shared_hook_registry


class HookEventBus:
    def __init__(self, registry: HookRegistry) -> None:
        self._registry = registry

    async def emit(self, event: HookEvent) -> HookDispatchResult:
        return await dispatch_hook_event(self._registry, event)


_shared_bus: HookEventBus | None = None


def get_shared_hook_event_bus() -> HookEventBus:
    global _shared_bus
    if _shared_bus is None:
        _shared_bus = HookEventBus(get_shared_hook_registry())
    return _shared_bus
