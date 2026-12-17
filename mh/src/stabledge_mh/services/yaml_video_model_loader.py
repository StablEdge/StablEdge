"""Video-domain YAML model loader."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

import yaml

_MODEL_CATALOG_DIR_NAME = "models"
_YAML_SUFFIXES: frozenset[str] = frozenset({".yaml", ".yml"})
_PRICING_YAML_SUFFIX = "_pricing.yaml"
_VIDEO_DOMAIN = "video"

_ALLOWED_TOP_LEVEL_KEYS: frozenset[str] = frozenset(
    {
        "model_id",
        "provider_model",
        "domain",
        "capabilities",
        "default_params",
        "constraints",
        "notes",
    }
)
_REQUIRED_KEYS: tuple[str, ...] = (
    "model_id",
    "provider_model",
    "domain",
    "capabilities",
    "default_params",
)


@dataclass(slots=True, frozen=True)
class YamlVideoModelEntry:
    """One parsed Video model YAML entry."""

    provider: str
    model_id: str
    provider_model: str
    domain: str
    capabilities: frozenset[str]
    default_params: dict[str, Any]
    constraints: dict[str, Any] | None
    source_path: Path
    notes: str | None = None


class YamlVideoModelLoaderError(ValueError):
    """Raised when Video YAML violates the schema."""


class YamlVideoModelLoader:
    """Read provider video model YAML catalogs."""

    def __init__(self, providers_root: Path) -> None:
        self._providers_root = providers_root

    def load_all(self) -> list[YamlVideoModelEntry]:
        video_root = self._providers_root / _VIDEO_DOMAIN
        if not video_root.is_dir():
            return []
        entries: list[YamlVideoModelEntry] = []
        for provider_dir in sorted(video_root.iterdir()):
            if provider_dir.is_dir():
                entries.extend(self._load_provider_dir(provider_dir))
        return entries

    def load_for_provider(self, provider: str) -> list[YamlVideoModelEntry]:
        return self._load_provider_dir(self._providers_root / _VIDEO_DOMAIN / provider)

    def _load_provider_dir(self, provider_dir: Path) -> list[YamlVideoModelEntry]:
        models_dir = provider_dir / _MODEL_CATALOG_DIR_NAME
        if not models_dir.is_dir():
            return []
        entries: list[YamlVideoModelEntry] = []
        seen_model_ids: set[str] = set()
        seen_provider_models: set[str] = set()
        for path in sorted(models_dir.iterdir()):
            if not path.is_file() or path.suffix not in _YAML_SUFFIXES:
                continue
            if path.name.endswith(_PRICING_YAML_SUFFIX):
                continue
            entry = _parse_yaml_file(provider=provider_dir.name, path=path)
            if entry.model_id in seen_model_ids:
                raise YamlVideoModelLoaderError(
                    f"duplicate video model_id '{entry.model_id}' in provider '{provider_dir.name}'"
                )
            if entry.provider_model in seen_provider_models:
                raise YamlVideoModelLoaderError(
                    f"duplicate video provider_model '{entry.provider_model}' in provider "
                    f"'{provider_dir.name}'"
                )
            seen_model_ids.add(entry.model_id)
            seen_provider_models.add(entry.provider_model)
            entries.append(entry)
        return entries


def _parse_yaml_file(*, provider: str, path: Path) -> YamlVideoModelEntry:
    try:
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise YamlVideoModelLoaderError(f"failed to parse YAML at {path}: {exc}") from exc
    if not isinstance(raw, Mapping):
        raise YamlVideoModelLoaderError(f"YAML at {path} must decode to a mapping")

    unknown = set(raw.keys()) - _ALLOWED_TOP_LEVEL_KEYS
    if unknown:
        raise YamlVideoModelLoaderError(
            f"YAML at {path} has unknown top-level keys: {sorted(unknown)}"
        )
    missing = [key for key in _REQUIRED_KEYS if key not in raw]
    if missing:
        raise YamlVideoModelLoaderError(f"YAML at {path} is missing required key(s): {missing}")

    domain = _require_str(raw, "domain", path)
    if domain != _VIDEO_DOMAIN:
        raise YamlVideoModelLoaderError(
            f"YAML at {path} has unsupported domain '{domain}'; expected '{_VIDEO_DOMAIN}'"
        )
    capabilities = raw["capabilities"]
    if not isinstance(capabilities, list) or not capabilities:
        raise YamlVideoModelLoaderError(f"YAML at {path} 'capabilities' must be a non-empty list")
    default_params = raw["default_params"]
    if not isinstance(default_params, Mapping):
        raise YamlVideoModelLoaderError(f"YAML at {path} 'default_params' must be a mapping")
    constraints = raw.get("constraints")
    if constraints is not None and not isinstance(constraints, Mapping):
        raise YamlVideoModelLoaderError(f"YAML at {path} 'constraints' must be a mapping")
    notes = raw.get("notes")
    if notes is not None and not isinstance(notes, str):
        raise YamlVideoModelLoaderError(f"YAML at {path} 'notes' must be a string")

    return YamlVideoModelEntry(
        provider=provider,
        model_id=_require_str(raw, "model_id", path),
        provider_model=_require_str(raw, "provider_model", path),
        domain=domain,
        capabilities=frozenset(str(capability) for capability in capabilities),
        default_params=dict(default_params),
        constraints=dict(constraints) if constraints is not None else None,
        source_path=path,
        notes=notes,
    )


def _require_str(raw: Mapping[str, Any], key: str, path: Path) -> str:
    value = raw.get(key)
    if not isinstance(value, str) or not value.strip():
        raise YamlVideoModelLoaderError(f"YAML at {path} field '{key}' must be a non-empty string")
    return value


__all__ = ["YamlVideoModelEntry", "YamlVideoModelLoader", "YamlVideoModelLoaderError"]
