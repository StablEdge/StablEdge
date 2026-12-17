"""Load the speech-domain (ASR) model declarations from YAML.

Layout: ``<providers_root>/asr/<provider>/models/*.yaml`` (one model per file;
``<provider>`` is a :class:`ProviderEnum` value). Only directories holding a
``models`` sub-directory are scanned, so Python packages such as
``openai_compatible`` live next to them untouched. Every layout rule is
enforced fail-fast; this loader is
independent of the image / video loaders.
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any

import yaml

from stabledge_mh.config.asr_constants import (
    ASR_ALLOWED_AUDIO_SUFFIXES,
    ASR_DEFAULT_MODEL_ID,
    ASR_MODEL_DOMAIN,
    ASR_MODEL_ID_MAX_LENGTH,
    ASR_YAML_MODELS_DIR,
    ASR_YAML_SUBDIR,
    ASR_YAML_SUFFIXES,
    OPENAI_ASR_FILE_FIELD,
    OPENAI_ASR_MODEL_FIELD,
)
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.asr_model import (
    ASR_CAPABILITY_TASK_TYPES,
    AsrModelConstraints,
    AsrModelFeatures,
    AsrModelSpec,
    AsrParamValue,
)

_TOP_LEVEL_KEYS = frozenset(
    {
        "model_id",
        "provider_model",
        "domain",
        "capabilities",
        "default_params",
        "constraints",
        "notes",
        "requires_company_allowlist",
        "features",
    }
)
_REQUIRED_KEYS = frozenset(
    {"model_id", "provider_model", "domain", "capabilities", "default_params"}
)
_CONSTRAINT_KEYS = frozenset({"max_file_size_mb", "max_duration_seconds", "formats"})
# ``features`` key -> capabilities, one of which a ``true`` value requires (a
# model may under-declare, never claim a feature no route of it returns).
_FEATURE_CAPABILITIES: Mapping[str, frozenset[str]] = {
    "diarization": frozenset({"asr_text_spk", "asr_text_spk_time"}),
    "segment_timestamps": frozenset({"asr_text_spk_time"}),
}
# Form fields the adapter sets itself; YAML must not override them.
_RESERVED_PARAM_KEYS = frozenset({OPENAI_ASR_FILE_FIELD, OPENAI_ASR_MODEL_FIELD})
# Same width as ``multimedia_models.provider_model_name``.
_PROVIDER_MODEL_MAX_LENGTH = 200
_PARAM_TYPES = (str, int, float, bool)


class YamlAsrModelLoaderError(ValueError):
    """An ASR model YAML file breaks the declaration rules."""


class YamlAsrModelLoader:
    """Scan, validate and cache the ASR model declarations."""

    def __init__(self, providers_root: Path) -> None:
        """
        :param providers_root: ``app/providers``; the ASR files sit under ``asr/``.
        """
        self._asr_root = Path(providers_root) / ASR_YAML_SUBDIR
        self._cache: tuple[AsrModelSpec, ...] | None = None

    def load_all(self) -> list[AsrModelSpec]:
        """Every declaration, sorted by ``(provider, model_id)``; read once.

        :raises YamlAsrModelLoaderError: on the first invalid file.
        """
        if self._cache is None:
            self._cache = tuple(self._scan())
        return list(self._cache)

    def find(self, model_id: str) -> AsrModelSpec | None:
        """The declaration of ``model_id`` (globally unique), else ``None``."""
        for spec in self.load_all():
            if spec.model_id == model_id:
                return spec
        return None

    def _scan(self) -> list[AsrModelSpec]:
        specs: list[AsrModelSpec] = []
        for models_dir in self._models_dirs():
            provider = _provider_of(models_dir)
            for path in sorted(models_dir.iterdir()):
                if path.is_file() and path.suffix.lower() in ASR_YAML_SUFFIXES:
                    specs.append(_parse_file(provider, path))
        _check_unique(specs)
        return sorted(specs, key=lambda spec: (spec.provider.value, spec.model_id))

    def _models_dirs(self) -> list[Path]:
        if not self._asr_root.is_dir():
            return []
        candidates = (child / ASR_YAML_MODELS_DIR for child in sorted(self._asr_root.iterdir()))
        return [path for path in candidates if path.is_dir()]


def _error(path: Path, detail: str) -> YamlAsrModelLoaderError:
    return YamlAsrModelLoaderError(f"ASR model YAML {path}: {detail}")


def _provider_of(models_dir: Path) -> ProviderEnum:
    name = models_dir.parent.name
    try:
        return ProviderEnum(name)
    except ValueError as exc:
        raise _error(models_dir, f"directory {name!r} is not a ProviderEnum value") from exc


def _read_mapping(path: Path) -> Mapping[str, Any]:
    try:
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        raise _error(path, f"cannot be parsed ({type(exc).__name__})") from exc
    if not isinstance(raw, Mapping):
        raise _error(path, "must decode to a mapping")
    return raw


def _check_keys(raw: Mapping[str, Any], path: Path) -> None:
    unknown = sorted(str(key) for key in raw if key not in _TOP_LEVEL_KEYS)
    if unknown:
        raise _error(path, f"unknown key(s) {unknown}")
    missing = sorted(_REQUIRED_KEYS - set(raw))
    if missing:
        raise _error(path, f"missing required key(s) {missing}")
    if raw["domain"] != ASR_MODEL_DOMAIN:
        raise _error(path, f"domain must be {ASR_MODEL_DOMAIN!r}")


def _parse_file(provider: ProviderEnum, path: Path) -> AsrModelSpec:
    raw = _read_mapping(path)
    _check_keys(raw, path)
    model_id = _require_name(raw, "model_id", path, ASR_MODEL_ID_MAX_LENGTH)
    capabilities = _parse_capabilities(raw["capabilities"], path)
    return AsrModelSpec(
        model_id=model_id,
        provider=provider,
        provider_model=_require_name(raw, "provider_model", path, _PROVIDER_MODEL_MAX_LENGTH),
        capabilities=capabilities,
        features=_parse_features(raw.get("features"), capabilities, path),
        default_params=_parse_default_params(raw["default_params"], path),
        constraints=_parse_constraints(raw.get("constraints"), path),
        notes=_parse_notes(raw.get("notes"), path),
        requires_company_allowlist=_parse_allowlist_flag(raw, model_id, path),
    )


def _require_name(raw: Mapping[str, Any], key: str, path: Path, max_length: int) -> str:
    value = raw[key]
    if not isinstance(value, str) or not value or value != value.strip():
        raise _error(path, f"{key} must be a non-empty string without surrounding spaces")
    if len(value) > max_length:
        raise _error(path, f"{key} is longer than {max_length} characters")
    return value


def _parse_capabilities(value: Any, path: Path) -> tuple[str, ...]:
    if not isinstance(value, list) or not value:
        raise _error(path, "capabilities must be a non-empty list")
    unknown = [item for item in value if item not in ASR_CAPABILITY_TASK_TYPES]
    if unknown:
        raise _error(path, f"unknown capability value(s) {unknown}")
    if len(set(value)) != len(value):
        raise _error(path, "capabilities contain duplicates")
    return tuple(value)


def _parse_default_params(value: Any, path: Path) -> dict[str, AsrParamValue]:
    if not isinstance(value, Mapping):
        raise _error(path, "default_params must be a mapping")
    params: dict[str, AsrParamValue] = {}
    for key, item in value.items():
        if not isinstance(key, str) or not key or key in _RESERVED_PARAM_KEYS:
            raise _error(path, f"default_params key {key!r} is not allowed")
        if not isinstance(item, _PARAM_TYPES):
            raise _error(path, f"default_params[{key!r}] must be a string, number or boolean")
        params[key] = item
    return params


def _parse_constraints(value: Any, path: Path) -> AsrModelConstraints:
    if value is None:
        return AsrModelConstraints()
    if not isinstance(value, Mapping):
        raise _error(path, "constraints must be a mapping")
    unknown = sorted(str(key) for key in value if key not in _CONSTRAINT_KEYS)
    if unknown:
        raise _error(path, f"unknown constraints key(s) {unknown}")
    return AsrModelConstraints(
        max_file_size_mb=_optional_positive_int(value, "max_file_size_mb", path),
        max_duration_seconds=_optional_positive_number(value, "max_duration_seconds", path),
        formats=_optional_formats(value.get("formats"), path),
    )


def _optional_positive_int(raw: Mapping[str, Any], key: str, path: Path) -> int | None:
    value = raw.get(key)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise _error(path, f"constraints.{key} must be a positive integer")
    return value


def _optional_positive_number(raw: Mapping[str, Any], key: str, path: Path) -> float | None:
    value = raw.get(key)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        raise _error(path, f"constraints.{key} must be a positive number")
    return float(value)


def _optional_formats(value: Any, path: Path) -> frozenset[str] | None:
    if value is None:
        return None
    if not isinstance(value, list) or not value:
        raise _error(path, "constraints.formats must be a non-empty list")
    suffixes: set[str] = set()
    for item in value:
        suffix = f".{item}" if isinstance(item, str) else ""
        if suffix not in ASR_ALLOWED_AUDIO_SUFFIXES:
            allowed = sorted(name.lstrip(".") for name in ASR_ALLOWED_AUDIO_SUFFIXES)
            raise _error(path, f"constraints.formats value {item!r} is not one of {allowed}")
        suffixes.add(suffix)
    return frozenset(suffixes)


def _parse_features(value: Any, capabilities: tuple[str, ...], path: Path) -> AsrModelFeatures:
    """Optional mapping of booleans; each ``true`` needs a matching capability."""
    if value is None:
        return AsrModelFeatures()
    if not isinstance(value, Mapping):
        raise _error(path, "features must be a mapping")
    unknown = sorted(str(key) for key in value if key not in _FEATURE_CAPABILITIES)
    if unknown:
        raise _error(path, f"unknown features key(s) {unknown}")
    flags: dict[str, bool] = {}
    for key, needed in _FEATURE_CAPABILITIES.items():
        flag = value.get(key, False)
        if not isinstance(flag, bool):
            raise _error(path, f"features.{key} must be a boolean")
        if flag and needed.isdisjoint(capabilities):
            raise _error(path, f"features.{key} needs one of the capabilities {sorted(needed)}")
        flags[key] = flag
    return AsrModelFeatures(
        diarization=flags["diarization"],
        segment_timestamps=flags["segment_timestamps"],
    )


def _parse_notes(value: Any, path: Path) -> str | None:
    if value is not None and not isinstance(value, str):
        raise _error(path, "notes must be a string")
    return value


def _parse_allowlist_flag(raw: Mapping[str, Any], model_id: str, path: Path) -> bool:
    """Optional boolean; the default model may not set it.

    The ``ASR_FUNASR_BASE_URL`` fallback credential has no allow-list, so the
    default model declaring one would be bypassed by that fallback.
    """
    value = raw.get("requires_company_allowlist", False)
    if not isinstance(value, bool):
        raise _error(path, "requires_company_allowlist must be a boolean")
    if value and model_id == ASR_DEFAULT_MODEL_ID:
        raise _error(path, f"{ASR_DEFAULT_MODEL_ID} cannot set requires_company_allowlist")
    return value


def _check_unique(specs: list[AsrModelSpec]) -> None:
    model_ids: set[str] = set()
    provider_models: set[tuple[ProviderEnum, str]] = set()
    for spec in specs:
        if spec.model_id in model_ids:
            raise YamlAsrModelLoaderError(f"ASR model_id {spec.model_id!r} is declared twice")
        identity = (spec.provider, spec.provider_model)
        if identity in provider_models:
            raise YamlAsrModelLoaderError(
                f"ASR provider_model {spec.provider_model!r} is declared twice "
                f"for provider {spec.provider.value!r}"
            )
        model_ids.add(spec.model_id)
        provider_models.add(identity)


__all__ = ["YamlAsrModelLoader", "YamlAsrModelLoaderError"]
