"""Optional adapter extension: adapters a build may leave out of its package.

:class:`~app.services.provider_adapter_router.ProviderAdapterRouter` wires a
fixed core set of adapters itself. The remaining adapters (relays, gateways
and runtimes that are inactive outside the official distribution) come from
one extension module, :data:`EXTENSION_MODULE`, loaded by name at run time.

* The server ships the module, so the router ends up with exactly the same
  adapters, instances and precedence as when it imported them directly.
* The Me wheel is built from a static import closure that does not follow a
  module named in a string, so the extension and the provider packages only it
  imports stay out of the wheel. There :func:`load_adapter_extension` returns
  ``None`` and the router holds the core set only.

Only a missing extension module counts as "not shipped"; any other import
error inside it propagates unchanged.
"""

from __future__ import annotations

import importlib
import importlib.util
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from stabledge_mh.domain.enums.provider_enum import ProviderEnum
    from stabledge_mh.providers.base import (
        BaseLlmAdapter,
        BaseMessagesAdapter,
        BaseResponsesAdapter,
        BaseTextAdapter,
    )

#: Module name relative to this package (the Me wheel renames the top package).
EXTENSION_MODULE = "server_adapters"


@dataclass(frozen=True, slots=True)
class AdapterExtension:
    """Adapters the extension adds, per dispatch table of the router.

    Every mapping is applied with ``dict.update`` at the point where the router
    used to assign the same entries itself, so later core assignments and the
    caller's explicit ``llm_adapters`` still win as before.
    """

    chat: dict[ProviderEnum, BaseTextAdapter] = field(default_factory=dict)
    responses: dict[ProviderEnum, BaseResponsesAdapter] = field(default_factory=dict)
    messages: dict[ProviderEnum, BaseMessagesAdapter] = field(default_factory=dict)
    llm: dict[ProviderEnum, BaseLlmAdapter] = field(default_factory=dict)
    by_key: dict[str, Any] = field(default_factory=dict)


def _extension_module_name() -> str:
    return f"{__package__}.{EXTENSION_MODULE}"


def extension_shipped() -> bool:
    """Whether this build contains the extension module."""
    return importlib.util.find_spec(_extension_module_name()) is not None


def _import_extension() -> Any | None:
    name = _extension_module_name()
    try:
        return importlib.import_module(name)
    except ModuleNotFoundError as exc:
        if exc.name != name:
            raise
        return None


def load_adapter_extension(overrides: dict[str, Any]) -> AdapterExtension | None:
    """Build the extension adapters, or ``None`` when the module is not shipped.

    :param overrides: adapter instances the caller passed to the router for
        extension slots (keyword name -> instance or ``None``); the extension
        uses them instead of building its own defaults.
    """
    module = _import_extension()
    if module is None:
        return None
    return module.build_adapter_extension(**overrides)


def composition_overrides() -> dict[str, Any]:
    """Shared-factory adapter instances for the server composition root.

    Empty when the extension is not shipped.
    """
    module = _import_extension()
    if module is None:
        return {}
    return module.composition_overrides()


__all__ = [
    "EXTENSION_MODULE",
    "AdapterExtension",
    "composition_overrides",
    "extension_shipped",
    "load_adapter_extension",
]
