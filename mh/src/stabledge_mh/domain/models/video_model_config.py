"""Domain model for video model runtime and capability configuration."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass(slots=True)
class VideoModelConfig:
    """Resolved model configuration used by the Video application layer."""

    model_id: str
    provider: str
    provider_model_name: str
    timeout_seconds: int
    uuid: str | None = None
    default_params: dict[str, Any] = field(default_factory=dict)
    constraints: dict[str, Any] | None = None
    capabilities: frozenset[str] = field(default_factory=frozenset)
    notes: str | None = None


__all__ = ["VideoModelConfig"]
