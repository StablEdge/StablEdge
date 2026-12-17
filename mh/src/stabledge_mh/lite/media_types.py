"""Image / video provider types of the Me core and the ``config`` of their models.

Alignment draft §11.4 (v0.3 plus the 12-07 addendum). Like the voice types,
each provider type is one row of data: the server adapter that serves it,
the routes it can serve, the header styles it can send, where requests go
and the extra provider fields it needs. Nothing branches on a type name.

Model behaviour (sizes, default parameters, capabilities, ``max_n``, video
input modes) always comes from the server catalogue YAML shipped with the
build (``app/providers/{image,video}/<provider>/models/*.yaml``); a model
``config`` only picks a catalogue row (``catalog_model``) and may set the
upstream name, the timeout, the concurrency and a note.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import quote

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.lite.config_model import AUTH_STYLE_BEARER, LiteModelEntry, LiteProviderEntry
from stabledge_mh.lite.constants import MODALITY_IMAGE, MODALITY_VIDEO
from stabledge_mh.providers.image.azure_openai.azure_openai_constants import IMAGE_API_VERSION
from stabledge_mh.services.yaml_image_model_loader import (
    YamlImageModelEntry,
    YamlImageModelLoader,
    YamlImageModelLoaderError,
)
from stabledge_mh.services.yaml_video_model_loader import (
    YamlVideoModelEntry,
    YamlVideoModelLoader,
    YamlVideoModelLoaderError,
)

logger = logging.getLogger("model_hub.lite.media_types")

Text = tuple[str, str]  # (zh-CN, en-US)

AUTH_STYLE_AZURE_API_KEY = "azure_api_key"
AUTH_STYLE_X_GOOG_API_KEY = "x_goog_api_key"
MEDIA_AUTH_STYLES: frozenset[str] = frozenset({AUTH_STYLE_AZURE_API_KEY, AUTH_STYLE_X_GOOG_API_KEY})
MEDIA_AUTH_LABELS: dict[str, Text] = {
    AUTH_STYLE_AZURE_API_KEY: ("api-key 请求头（Azure 默认）", "api-key header (Azure default)"),
    AUTH_STYLE_X_GOOG_API_KEY: ("Google API Key", "Google API key"),
}

ENDPOINT_IMAGE_GENERATION = "image_generation"
ENDPOINT_IMAGE_EDIT = "image_edit"
ENDPOINT_VIDEO_GENERATION = "video_generation"
_ENDPOINT_ORDER: tuple[str, ...] = (
    ENDPOINT_IMAGE_GENERATION,
    ENDPOINT_IMAGE_EDIT,
    ENDPOINT_VIDEO_GENERATION,
)

MEDIA_TIMEOUT_RANGE: tuple[int, int] = (30, 1800)
MEDIA_DEFAULT_TIMEOUT_SECONDS = 300
MEDIA_CONCURRENCY_RANGE: tuple[int, int] = (1, 8)
MEDIA_DEFAULT_CONCURRENCY = 2
MEDIA_PROVIDER_MODEL_MAX = 200
MEDIA_NOTES_MAX = 2000
MEDIA_CONFIG_KEYS: frozenset[str] = frozenset(
    {"catalog_model", "provider_model", "timeout_seconds", "max_concurrency", "notes"}
)

_PROVIDERS_ROOT = Path(__file__).resolve().parents[1] / "providers"
_GROUP_BASIC = "basic"
_GROUP_ADVANCED = "advanced"


@dataclass(frozen=True, slots=True)
class MediaProviderField:
    """An extra string field of a provider entry's ``config`` (form schema data)."""

    key: str
    title: Text
    pattern: str
    max_length: int
    required: bool
    group: str
    order: int
    default: str | None = None
    description: Text | None = None


@dataclass(frozen=True, slots=True)
class MediaTypeSpec:
    """One image / video provider type.

    :ivar provider: server adapter key (``ProviderEnum``); also the catalogue
        directory ``app/providers/<modality>/<provider>/models``.
    :ivar auth_styles: header styles the adapter can send; the first is the default.
    :ivar default_base_url: where requests go when ``base_url`` is not set;
        ``{field}`` placeholders are filled from :attr:`provider_fields`.
    :ivar base_url_editable: ``False``: the SDK / adapter decides the address,
        the form has no ``base_url`` and :attr:`default_base_url` is only the
        origin keys are bound to.
    :ivar base_url_root_only: ``base_url`` must be a bare ``scheme://host[:port]``
        (one trailing ``/`` is tolerated): :attr:`request_url_template` appends
        the whole path, so a pasted endpoint URL would double it.
    :ivar request_url_template: per-model request URL handed to the adapter as
        ``credential.base_url`` (``{base_url}``, ``{provider_model}``); ``None``
        sends the provider's effective base URL.
    :ivar auth_extra: ``credential.extra_config`` per auth style.
    """

    type: str
    modality: str
    provider: ProviderEnum
    label: str
    label_zh: str
    endpoints: tuple[str, ...]
    auth_styles: tuple[str, ...]
    default_base_url: str | None
    base_url_editable: bool = True
    base_url_root_only: bool = False
    provider_fields: tuple[MediaProviderField, ...] = ()
    request_url_template: str | None = None
    auth_extra: Mapping[str, Mapping[str, str]] = field(default_factory=dict)

    @property
    def default_auth_style(self) -> str:
        return self.auth_styles[0]

    @property
    def base_url_required(self) -> bool:
        return self.base_url_editable and self.default_base_url is None

    def field_keys(self) -> frozenset[str]:
        return frozenset(item.key for item in self.provider_fields)


_ARK_V3 = "https://ark.cn-beijing.volces.com/api/v3"
_GOOGLE_LOCATION = MediaProviderField(
    key="location",
    title=("区域", "Location"),
    pattern=r"^[a-z0-9-]{2,40}$",
    max_length=40,
    required=False,
    group=_GROUP_ADVANCED,
    order=30,
    default="us-central1",
)
_GOOGLE_PROJECT = MediaProviderField(
    key="project_id",
    title=("项目 ID", "Project ID"),
    pattern=r"^[a-z][a-z0-9-]{4,28}[a-z0-9]$",
    max_length=30,
    required=True,
    group=_GROUP_BASIC,
    order=20,
    description=("Google Cloud 项目 ID", "Google Cloud project id"),
)

MEDIA_TYPE_CATALOG: tuple[MediaTypeSpec, ...] = (
    MediaTypeSpec(
        type="ark_image",
        modality=MODALITY_IMAGE,
        provider=ProviderEnum.VOLCENGINE,
        label="Volcengine Ark image (Seedream)",
        label_zh="火山方舟生图（Seedream）",
        endpoints=(ENDPOINT_IMAGE_GENERATION, ENDPOINT_IMAGE_EDIT),
        auth_styles=(AUTH_STYLE_BEARER,),
        default_base_url=_ARK_V3,
    ),
    MediaTypeSpec(
        type="azure_openai_image",
        modality=MODALITY_IMAGE,
        provider=ProviderEnum.AZURE_OPENAI,
        label="Azure OpenAI image (gpt-image)",
        label_zh="Azure OpenAI 生图（gpt-image）",
        endpoints=(ENDPOINT_IMAGE_GENERATION, ENDPOINT_IMAGE_EDIT),
        auth_styles=(AUTH_STYLE_AZURE_API_KEY, AUTH_STYLE_BEARER),
        default_base_url=None,
        base_url_root_only=True,
        request_url_template=(
            "{base_url}/openai/deployments/{provider_model}/images/generations"
            f"?api-version={IMAGE_API_VERSION}"
        ),
        auth_extra={AUTH_STYLE_BEARER: {"auth_mode": "bearer"}},
    ),
    MediaTypeSpec(
        type="vertex_ai_image",
        modality=MODALITY_IMAGE,
        provider=ProviderEnum.VERTEX_AI,
        label="Vertex AI image (Gemini, API key)",
        label_zh="Vertex AI 生图（Gemini，API Key）",
        endpoints=(ENDPOINT_IMAGE_GENERATION, ENDPOINT_IMAGE_EDIT),
        auth_styles=(AUTH_STYLE_X_GOOG_API_KEY,),
        default_base_url="https://aiplatform.googleapis.com",
        base_url_editable=False,
        auth_extra={AUTH_STYLE_X_GOOG_API_KEY: {"credential_kind": "api_key"}},
    ),
    MediaTypeSpec(
        type="ark_video",
        modality=MODALITY_VIDEO,
        provider=ProviderEnum.SEEDANCE,
        label="Volcengine Ark video (Seedance)",
        label_zh="火山方舟视频（Seedance）",
        endpoints=(ENDPOINT_VIDEO_GENERATION,),
        auth_styles=(AUTH_STYLE_BEARER,),
        default_base_url=_ARK_V3,
    ),
    MediaTypeSpec(
        type="kling_video",
        modality=MODALITY_VIDEO,
        provider=ProviderEnum.KLING,
        label="Kling video",
        label_zh="可灵视频",
        endpoints=(ENDPOINT_VIDEO_GENERATION,),
        auth_styles=(AUTH_STYLE_BEARER,),
        default_base_url="https://api-beijing.klingai.com",
    ),
    MediaTypeSpec(
        type="vertex_ai_video",
        modality=MODALITY_VIDEO,
        provider=ProviderEnum.VEO3,
        label="Vertex AI video (Veo, API key)",
        label_zh="Vertex AI 视频（Veo，API Key）",
        endpoints=(ENDPOINT_VIDEO_GENERATION,),
        auth_styles=(AUTH_STYLE_X_GOOG_API_KEY,),
        default_base_url="https://{location}-aiplatform.googleapis.com",
        base_url_editable=False,
        provider_fields=(_GOOGLE_PROJECT, _GOOGLE_LOCATION),
    ),
)


def media_type_spec(provider_type: str | None) -> MediaTypeSpec | None:
    for spec in MEDIA_TYPE_CATALOG:
        if spec.type == provider_type:
            return spec
    return None


def media_types(modality: str | None = None) -> frozenset[str]:
    return frozenset(
        spec.type for spec in MEDIA_TYPE_CATALOG if modality is None or spec.modality == modality
    )


# ----- catalogue -----


@dataclass(frozen=True, slots=True)
class CatalogModel:
    """One catalogue YAML row a model ``config`` can point at."""

    catalog_model: str
    provider_model: str
    capabilities: tuple[str, ...]
    notes: str | None
    max_n: int | None
    entry: YamlImageModelEntry | YamlVideoModelEntry

    def to_dict(self) -> dict[str, Any]:
        return {
            "catalog_model": self.catalog_model,
            "provider_model": self.provider_model,
            "capabilities": list(self.capabilities),
            "display_name": self.catalog_model,
            "notes": self.notes,
        }


def _ordered(capabilities: frozenset[Any]) -> tuple[str, ...]:
    values = {getattr(item, "value", item) for item in capabilities}
    known = [name for name in _ENDPOINT_ORDER if name in values]
    return tuple(known + sorted(str(item) for item in values if item not in known))


def _max_n(constraints: Mapping[str, Any] | None) -> int | None:
    value = (constraints or {}).get("max_n")
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _load_catalog(spec: MediaTypeSpec) -> tuple[CatalogModel, ...]:
    entries: list[YamlImageModelEntry] | list[YamlVideoModelEntry]
    try:
        if spec.modality == MODALITY_IMAGE:
            entries = YamlImageModelLoader(_PROVIDERS_ROOT).load_for_provider(spec.provider)
        else:
            entries = YamlVideoModelLoader(_PROVIDERS_ROOT).load_for_provider(spec.provider.value)
    except (YamlImageModelLoaderError, YamlVideoModelLoaderError, OSError):
        logger.exception("media catalogue of type %s could not be loaded", spec.type)
        return ()
    return tuple(
        CatalogModel(
            catalog_model=entry.model_id,
            provider_model=entry.provider_model,
            capabilities=_ordered(entry.capabilities),
            notes=entry.notes,
            max_n=_max_n(entry.constraints),
            entry=entry,
        )
        for entry in sorted(entries, key=lambda item: item.model_id)
    )


@lru_cache(maxsize=None)
def catalog_models(provider_type: str) -> tuple[CatalogModel, ...]:
    """Catalogue rows of a media type (read once; the catalogue ships with the build)."""
    spec = media_type_spec(provider_type)
    return _load_catalog(spec) if spec is not None else ()


def catalog_model(provider_type: str, name: str | None) -> CatalogModel | None:
    for row in catalog_models(provider_type):
        if row.catalog_model == name:
            return row
    return None


# ----- provider entries -----


def provider_field_values(spec: MediaTypeSpec, provider: LiteProviderEntry) -> dict[str, str]:
    """Declared extra fields of the entry, defaults filled in."""
    values: dict[str, str] = {}
    for item in spec.provider_fields:
        raw = provider.config.get(item.key)
        if isinstance(raw, str) and raw.strip():
            values[item.key] = raw.strip()
        elif item.default is not None:
            values[item.key] = item.default
    return values


def media_base_url(spec: MediaTypeSpec, provider: LiteProviderEntry) -> str | None:
    """Where this entry's requests go (and the origin its keys are bound to)."""
    if spec.base_url_editable and provider.base_url:
        return provider.base_url.rstrip("/")
    if spec.default_base_url is None:
        return None
    try:
        return spec.default_base_url.format(**provider_field_values(spec, provider))
    except KeyError:
        return None  # a required field is missing; the validator reports it


def declared_base_url(spec: MediaTypeSpec) -> str | None:
    """The row's default address with field defaults filled in (``provider-types``)."""
    if spec.default_base_url is None:
        return None
    defaults = {item.key: item.default for item in spec.provider_fields if item.default}
    try:
        return spec.default_base_url.format(**defaults)
    except KeyError:
        return None


def request_url(spec: MediaTypeSpec, base_url: str, provider_model: str) -> str:
    """``credential.base_url`` for one model of the entry."""
    if spec.request_url_template is None:
        return base_url
    return spec.request_url_template.format(
        base_url=base_url.rstrip("/"), provider_model=quote(provider_model, safe="")
    )


def auth_extra(spec: MediaTypeSpec, auth_style: str) -> dict[str, str]:
    return dict(spec.auth_extra.get(auth_style, {}))


# ----- validation -----


@dataclass(frozen=True, slots=True)
class MediaConfigIssue:
    """One problem in a media ``config``; ``path`` is relative to it (``/catalog_model``)."""

    path: str
    message: str
    rule: str


def validate_media_provider_fields(
    config: Mapping[str, Any], spec: MediaTypeSpec
) -> list[MediaConfigIssue]:
    """The type's extra provider fields (unknown keys are the caller's business)."""
    issues: list[MediaConfigIssue] = []
    for item in spec.provider_fields:
        value = config.get(item.key)
        path = f"/{item.key}"
        if value is None:
            if item.required:
                issues.append(MediaConfigIssue(path, f"'{item.key}' is required", "required"))
            continue
        if not isinstance(value, str) or not value.strip():
            issues.append(MediaConfigIssue(path, "must be a non-empty string", "type"))
        elif len(value) > item.max_length:
            issues.append(
                MediaConfigIssue(path, f"must be at most {item.max_length} characters", "maxLength")
            )
        elif not re.fullmatch(item.pattern, value.strip()):
            issues.append(MediaConfigIssue(path, f"must match {item.pattern}", "pattern"))
    return issues


def _int_issue(
    config: Mapping[str, Any], key: str, bounds: tuple[int, int]
) -> MediaConfigIssue | None:
    value = config.get(key)
    if value is None:
        return None
    low, high = bounds
    if isinstance(value, bool) or not isinstance(value, int):
        return MediaConfigIssue(f"/{key}", "must be an integer", "type")
    if not low <= value <= high:
        return MediaConfigIssue(f"/{key}", f"must be between {low} and {high}", "minimum")
    return None


def _str_issue(
    config: Mapping[str, Any], key: str, max_len: int, *, allow_empty: bool
) -> MediaConfigIssue | None:
    value = config.get(key)
    if value is None:
        return None
    if not isinstance(value, str) or (not allow_empty and not value.strip()):
        return MediaConfigIssue(f"/{key}", "must be a non-empty string", "type")
    if len(value) > max_len:
        return MediaConfigIssue(f"/{key}", f"must be at most {max_len} characters", "maxLength")
    return None


def validate_media_model_config(
    config: Mapping[str, Any], spec: MediaTypeSpec | None
) -> list[MediaConfigIssue]:
    """Model ``config`` of an image / video model; ``spec=None`` skips the catalogue check."""
    issues: list[MediaConfigIssue] = []
    for key in config:
        if key not in MEDIA_CONFIG_KEYS:
            issues.append(MediaConfigIssue(f"/{key}", f"unknown field '{key}'", "unknown"))
    name = config.get("catalog_model")
    if name is None:
        issues.append(MediaConfigIssue("/catalog_model", "'catalog_model' is required", "required"))
    elif not isinstance(name, str) or not name.strip():
        issues.append(MediaConfigIssue("/catalog_model", "must be a non-empty string", "type"))
    elif spec is not None and catalog_model(spec.type, name) is None:
        known = [row.catalog_model for row in catalog_models(spec.type)]
        issues.append(
            MediaConfigIssue(
                "/catalog_model",
                f"'{name}' is not in the catalogue of type '{spec.type}' (one of {known})",
                "enum",
            )
        )
    for issue in (
        _str_issue(config, "provider_model", MEDIA_PROVIDER_MODEL_MAX, allow_empty=False),
        _str_issue(config, "notes", MEDIA_NOTES_MAX, allow_empty=True),
        _int_issue(config, "timeout_seconds", MEDIA_TIMEOUT_RANGE),
        _int_issue(config, "max_concurrency", MEDIA_CONCURRENCY_RANGE),
    ):
        if issue is not None:
            issues.append(issue)
    return issues


# ----- model helpers -----


def model_catalog_row(model: LiteModelEntry, spec: MediaTypeSpec) -> CatalogModel | None:
    return catalog_model(spec.type, model.config.get("catalog_model"))


def effective_provider_model(model: LiteModelEntry, row: CatalogModel) -> str:
    """``config.provider_model`` (Ark endpoint ids, Azure deployments) or the catalogue's."""
    value = model.config.get("provider_model")
    return value.strip() if isinstance(value, str) and value.strip() else row.provider_model


def media_timeout_seconds(model: LiteModelEntry) -> int:
    value = model.config.get("timeout_seconds")
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return MEDIA_DEFAULT_TIMEOUT_SECONDS


def media_concurrency(model: LiteModelEntry) -> int:
    value = model.config.get("max_concurrency")
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return MEDIA_DEFAULT_CONCURRENCY


__all__ = [
    "AUTH_STYLE_AZURE_API_KEY",
    "AUTH_STYLE_X_GOOG_API_KEY",
    "ENDPOINT_IMAGE_EDIT",
    "ENDPOINT_IMAGE_GENERATION",
    "ENDPOINT_VIDEO_GENERATION",
    "MEDIA_AUTH_LABELS",
    "MEDIA_AUTH_STYLES",
    "MEDIA_CONCURRENCY_RANGE",
    "MEDIA_CONFIG_KEYS",
    "MEDIA_DEFAULT_CONCURRENCY",
    "MEDIA_DEFAULT_TIMEOUT_SECONDS",
    "MEDIA_NOTES_MAX",
    "MEDIA_PROVIDER_MODEL_MAX",
    "MEDIA_TIMEOUT_RANGE",
    "MEDIA_TYPE_CATALOG",
    "CatalogModel",
    "MediaConfigIssue",
    "MediaProviderField",
    "MediaTypeSpec",
    "auth_extra",
    "catalog_model",
    "catalog_models",
    "declared_base_url",
    "effective_provider_model",
    "media_base_url",
    "media_concurrency",
    "media_timeout_seconds",
    "media_type_spec",
    "media_types",
    "model_catalog_row",
    "provider_field_values",
    "request_url",
    "validate_media_model_config",
    "validate_media_provider_fields",
]
