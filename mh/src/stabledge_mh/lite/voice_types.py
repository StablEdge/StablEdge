"""Voice (ASR) provider types of the Me core and the ``config`` of voice models.

The LLM types come from the runtime catalogue; speech recognition has its
own small table here, declared as data: which adapter serves the type, the
header styles it can send, the recognition routes it can serve and the
result features it delivers. Nothing branches on a type name, so adding a
row is enough for a new protocol served by an existing adapter.

Voice model ``config`` keeps the field names of the server ASR YAML loader
(``app/services/yaml_asr_model_loader.py``, alignment draft §3.2): only
``domain``, ``model_id`` and ``requires_company_allowlist`` are dropped (the
entry carries its own id, Me has no companies). Me relaxes two rules and
adds two fields:

* ``capabilities`` may be omitted (the type's routes) and ``default_params``
  may be omitted (``{}``);
* ``provider_model`` may be omitted (the model id);
* ``timeout_seconds`` and ``max_concurrency`` take the place of the server
  row's ``extra_config.timeout_seconds`` / ``max_concurrency``.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from stabledge_mh.config.asr_constants import (
    ASR_ALLOWED_AUDIO_SUFFIXES,
    ASR_DEFAULT_ENDPOINT_CONCURRENCY,
    FUNASR_DEFAULT_TIMEOUT_SECONDS,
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
from stabledge_mh.lite.config_model import AUTH_STYLE_BEARER, AUTH_STYLE_NONE, LiteModelEntry

CAPABILITY_TEXT = "asr_text"
CAPABILITY_TEXT_SPK = "asr_text_spk"
CAPABILITY_TEXT_SPK_TIME = "asr_text_spk_time"
# Canonical order of the recognition routes (``modes`` lists follow it).
CAPABILITY_ORDER: tuple[str, ...] = (CAPABILITY_TEXT, CAPABILITY_TEXT_SPK, CAPABILITY_TEXT_SPK_TIME)

PROTOCOL_FUNASR_HTTP = "funasr_http"
PROTOCOL_OPENAI_TRANSCRIPTIONS = "openai_audio_transcriptions"

VOICE_PROVIDER_MODEL_MAX = 200
VOICE_NOTES_MAX = 2000
VOICE_TIMEOUT_RANGE: tuple[int, int] = (5, 7200)
VOICE_CONCURRENCY_RANGE: tuple[int, int] = (1, 32)
_PARAM_TYPES = (str, int, float, bool)
_RESERVED_PARAM_KEYS = frozenset({OPENAI_ASR_FILE_FIELD, OPENAI_ASR_MODEL_FIELD})
_CONSTRAINT_KEYS = frozenset({"max_file_size_mb", "max_duration_seconds", "formats"})
# ``features`` key -> capabilities one of which a ``true`` value needs (same rule as the YAML loader).
_FEATURE_CAPABILITIES: dict[str, frozenset[str]] = {
    "diarization": frozenset({CAPABILITY_TEXT_SPK, CAPABILITY_TEXT_SPK_TIME}),
    "segment_timestamps": frozenset({CAPABILITY_TEXT_SPK_TIME}),
}
VOICE_CONFIG_KEYS: frozenset[str] = frozenset(
    {
        "provider_model",
        "capabilities",
        "default_params",
        "constraints",
        "features",
        "notes",
        "timeout_seconds",
        "max_concurrency",
    }
)


@dataclass(frozen=True, slots=True)
class VoiceTypeSpec:
    """One voice provider type.

    :ivar type: the provider entry's ``type`` value.
    :ivar provider: adapter key in :class:`AsrProviderAdapterRouter`.
    :ivar auth_styles: header styles the adapter can send; the first is the default.
    :ivar capabilities: recognition routes the adapter serves (YAML capability values).
    :ivar features: result features the adapter delivers for routes that allow them.
    :ivar status_probe: the adapter answers ``/v1/asr/is_running`` (liveness probe).
    """

    type: str
    provider: ProviderEnum
    label: str
    label_zh: str
    protocol: str
    auth_styles: tuple[str, ...]
    capabilities: tuple[str, ...]
    features: AsrModelFeatures
    status_probe: bool

    @property
    def default_auth_style(self) -> str:
        return self.auth_styles[0]


VOICE_TYPE_CATALOG: tuple[VoiceTypeSpec, ...] = (
    VoiceTypeSpec(
        type="funasr",
        provider=ProviderEnum.FUNASR,
        label="FunASR (self-hosted)",
        label_zh="FunASR（自部署）",
        protocol=PROTOCOL_FUNASR_HTTP,
        # The FunASR service takes no key; it must live on this machine or the private network.
        auth_styles=(AUTH_STYLE_NONE,),
        capabilities=CAPABILITY_ORDER,
        features=AsrModelFeatures(diarization=True, segment_timestamps=True),
        status_probe=True,
    ),
    VoiceTypeSpec(
        type="general_transcriptions",
        provider=ProviderEnum.OPENAI,
        label="OpenAI-compatible transcription",
        label_zh="OpenAI 兼容转写",
        protocol=PROTOCOL_OPENAI_TRANSCRIPTIONS,
        auth_styles=(AUTH_STYLE_BEARER, AUTH_STYLE_NONE),
        capabilities=(CAPABILITY_TEXT,),
        features=AsrModelFeatures(),
        status_probe=False,
    ),
)


def voice_type_spec(provider_type: str | None) -> VoiceTypeSpec | None:
    for spec in VOICE_TYPE_CATALOG:
        if spec.type == provider_type:
            return spec
    return None


def voice_types() -> frozenset[str]:
    return frozenset(spec.type for spec in VOICE_TYPE_CATALOG)


@dataclass(frozen=True, slots=True)
class VoiceConfigIssue:
    """One problem in a voice model ``config``; ``path`` is relative to it (``/constraints/formats``)."""

    path: str
    message: str
    rule: str


class _Checker:
    def __init__(self) -> None:
        self.issues: list[VoiceConfigIssue] = []

    def add(self, path: str, message: str, rule: str) -> None:
        self.issues.append(VoiceConfigIssue(path, message, rule))

    def positive_int(self, raw: Mapping[str, Any], key: str, path: str) -> None:
        value = raw.get(key)
        if value is not None and (
            isinstance(value, bool) or not isinstance(value, int) or value <= 0
        ):
            self.add(f"{path}/{key}", "must be a positive integer", "type")

    def positive_number(self, raw: Mapping[str, Any], key: str, path: str) -> None:
        value = raw.get(key)
        if value is not None and (
            isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0
        ):
            self.add(f"{path}/{key}", "must be a positive number", "type")

    def int_range(self, raw: Mapping[str, Any], key: str, bounds: tuple[int, int]) -> None:
        value = raw.get(key)
        if value is None:
            return
        low, high = bounds
        if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
            self.add(f"/{key}", f"must be an integer between {low} and {high}", "range")


def _allowed_formats() -> list[str]:
    return sorted(name.lstrip(".") for name in ASR_ALLOWED_AUDIO_SUFFIXES)


def validate_voice_config(
    config: Mapping[str, Any], spec: VoiceTypeSpec | None, *, check_unknown: bool = True
) -> list[VoiceConfigIssue]:
    """Every rule of the YAML loader that applies to a config entry, plus the type's limits.

    ``spec`` ``None`` (the provider's type is not a voice type; reported
    elsewhere) checks the fields against every known capability.

    :param check_unknown: report unknown top-level fields (the config loader
        does that itself, together with plaintext-secret names).
    """
    check = _Checker()
    if check_unknown:
        for key in sorted(str(item) for item in config if item not in VOICE_CONFIG_KEYS):
            check.add(f"/{key}", f"unknown field '{key}'", "unknown")
    provider_model = config.get("provider_model")
    if provider_model is not None and (
        not isinstance(provider_model, str)
        or not provider_model
        or provider_model != provider_model.strip()
        or len(provider_model) > VOICE_PROVIDER_MODEL_MAX
    ):
        check.add(
            "/provider_model",
            f"must be a non-empty string without surrounding spaces, at most "
            f"{VOICE_PROVIDER_MODEL_MAX} characters",
            "type",
        )
    capabilities = _check_capabilities(check, config.get("capabilities"), spec)
    _check_default_params(check, config.get("default_params"))
    _check_constraints(check, config.get("constraints"))
    _check_features(check, config.get("features"), capabilities)
    notes = config.get("notes")
    if notes is not None and (not isinstance(notes, str) or len(notes) > VOICE_NOTES_MAX):
        check.add("/notes", f"must be a string of at most {VOICE_NOTES_MAX} characters", "type")
    check.int_range(config, "timeout_seconds", VOICE_TIMEOUT_RANGE)
    check.int_range(config, "max_concurrency", VOICE_CONCURRENCY_RANGE)
    return check.issues


def _check_capabilities(check: _Checker, value: Any, spec: VoiceTypeSpec | None) -> tuple[str, ...]:
    allowed = spec.capabilities if spec is not None else CAPABILITY_ORDER
    if value is None:
        return allowed
    if not isinstance(value, list) or not value:
        check.add("/capabilities", "must be a non-empty list", "type")
        return allowed
    unknown = [item for item in value if item not in ASR_CAPABILITY_TASK_TYPES]
    if unknown:
        check.add("/capabilities", f"unknown capability value(s) {unknown}", "enum")
        return allowed
    if len(set(value)) != len(value):
        check.add("/capabilities", "capabilities contain duplicates", "uniqueItems")
    unserved = [item for item in value if item not in allowed]
    if unserved:
        check.add(
            "/capabilities",
            f"this provider type only serves {list(allowed)}; not {unserved}",
            "enum",
        )
    return tuple(item for item in value if item in allowed)


def _check_default_params(check: _Checker, value: Any) -> None:
    if value is None:
        return
    if not isinstance(value, Mapping):
        check.add("/default_params", "must be a mapping", "type")
        return
    for key, item in value.items():
        if not isinstance(key, str) or not key or key in _RESERVED_PARAM_KEYS:
            check.add(f"/default_params/{key}", f"key {key!r} is not allowed", "reserved")
        elif not isinstance(item, _PARAM_TYPES):
            check.add(f"/default_params/{key}", "must be a string, number or boolean", "type")


def _check_constraints(check: _Checker, value: Any) -> None:
    if value is None:
        return
    if not isinstance(value, Mapping):
        check.add("/constraints", "must be a mapping", "type")
        return
    for key in sorted(str(item) for item in value if item not in _CONSTRAINT_KEYS):
        check.add(f"/constraints/{key}", f"unknown field '{key}'", "unknown")
    check.positive_int(value, "max_file_size_mb", "/constraints")
    check.positive_number(value, "max_duration_seconds", "/constraints")
    formats = value.get("formats")
    if formats is None:
        return
    if not isinstance(formats, list) or not formats:
        check.add("/constraints/formats", "must be a non-empty list", "type")
        return
    for item in formats:
        if not isinstance(item, str) or f".{item}" not in ASR_ALLOWED_AUDIO_SUFFIXES:
            check.add(
                "/constraints/formats", f"{item!r} is not one of {_allowed_formats()}", "enum"
            )


def _check_features(check: _Checker, value: Any, capabilities: tuple[str, ...]) -> None:
    if value is None:
        return
    if not isinstance(value, Mapping):
        check.add("/features", "must be a mapping", "type")
        return
    for key in sorted(str(item) for item in value if item not in _FEATURE_CAPABILITIES):
        check.add(f"/features/{key}", f"unknown field '{key}'", "unknown")
    for key, needed in _FEATURE_CAPABILITIES.items():
        flag = value.get(key, False)
        if not isinstance(flag, bool):
            check.add(f"/features/{key}", "must be a boolean", "type")
        elif flag and needed.isdisjoint(capabilities):
            check.add(
                f"/features/{key}", f"needs one of the capabilities {sorted(needed)}", "dependency"
            )


# ----- spec building (the config is already valid) -----


def model_capabilities(config: Mapping[str, Any], spec: VoiceTypeSpec) -> tuple[str, ...]:
    """Declared capabilities the type serves, in canonical order; default: all of the type's."""
    raw = config.get("capabilities")
    declared = set(raw) if isinstance(raw, list) and raw else set(spec.capabilities)
    return tuple(
        item for item in CAPABILITY_ORDER if item in declared and item in spec.capabilities
    )


def _features(
    config: Mapping[str, Any], spec: VoiceTypeSpec, capabilities: tuple[str, ...]
) -> AsrModelFeatures:
    raw = config.get("features")
    if isinstance(raw, Mapping):
        wanted = {key: bool(raw.get(key, False)) for key in _FEATURE_CAPABILITIES}
    else:
        wanted = {
            "diarization": spec.features.diarization,
            "segment_timestamps": spec.features.segment_timestamps,
        }
    flags = {
        key: wanted[key] and not needed.isdisjoint(capabilities)
        for key, needed in _FEATURE_CAPABILITIES.items()
    }
    return AsrModelFeatures(
        diarization=flags["diarization"], segment_timestamps=flags["segment_timestamps"]
    )


def _constraints(config: Mapping[str, Any]) -> AsrModelConstraints:
    raw = config.get("constraints")
    if not isinstance(raw, Mapping):
        return AsrModelConstraints()
    size = raw.get("max_file_size_mb")
    duration = raw.get("max_duration_seconds")
    formats = raw.get("formats")
    return AsrModelConstraints(
        max_file_size_mb=size if isinstance(size, int) and not isinstance(size, bool) else None,
        max_duration_seconds=float(duration)
        if isinstance(duration, (int, float)) and not isinstance(duration, bool)
        else None,
        formats=frozenset(f".{item}" for item in formats)
        if isinstance(formats, list) and formats
        else None,
    )


def _default_params(config: Mapping[str, Any]) -> dict[str, AsrParamValue]:
    raw = config.get("default_params")
    if not isinstance(raw, Mapping):
        return {}
    return {str(key): value for key, value in raw.items() if isinstance(value, _PARAM_TYPES)}


def asr_model_spec(model: LiteModelEntry, spec: VoiceTypeSpec) -> AsrModelSpec:
    """The server ASR declaration of one voice model entry."""
    config = model.config
    capabilities = model_capabilities(config, spec)
    provider_model = config.get("provider_model")
    notes = config.get("notes")
    return AsrModelSpec(
        model_id=model.model_id,
        provider=spec.provider,
        provider_model=provider_model
        if isinstance(provider_model, str) and provider_model
        else model.model_id,
        capabilities=capabilities,
        default_params=_default_params(config),
        constraints=_constraints(config),
        notes=notes if isinstance(notes, str) else None,
        requires_company_allowlist=False,
        features=_features(config, spec, capabilities),
    )


def model_timeout_seconds(model: LiteModelEntry, provider_timeout: int | None) -> float:
    """Model ``timeout_seconds``, else the provider's, else the FunASR default (1800 s)."""
    value = model.config.get("timeout_seconds")
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return float(value)
    if provider_timeout is not None:
        return float(provider_timeout)
    return FUNASR_DEFAULT_TIMEOUT_SECONDS


def model_concurrency(model: LiteModelEntry) -> int:
    value = model.config.get("max_concurrency")
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return value
    return ASR_DEFAULT_ENDPOINT_CONCURRENCY


__all__ = [
    "CAPABILITY_ORDER",
    "VOICE_CONFIG_KEYS",
    "VOICE_TYPE_CATALOG",
    "VoiceConfigIssue",
    "VoiceTypeSpec",
    "asr_model_spec",
    "model_capabilities",
    "model_concurrency",
    "model_timeout_seconds",
    "validate_voice_config",
    "voice_type_spec",
    "voice_types",
]
