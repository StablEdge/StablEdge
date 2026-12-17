"""Image-domain YAML model loader.

Provider subdomains live under
``app/providers/{llm,image,video}/<provider>/models/*.yaml``. The
loader still accepts the legacy flat layout
``app/providers/<provider>/models/*.yaml`` so unit tests that fabricate
fixtures in ``tmp_path`` keep working without rewrites.

The loader is offline-testable; a model is registered into the
in-memory image-model registry only once the matching provider adapter
exists. Keeping the runtime activation tied to the adapter avoids
the half-active state where ``model=gpt-image-2`` resolves but no
adapter can serve the call.

Loading priority:

1. ``SQL.provider_config_key`` precisely matches YAML ``model_id``.
2. ``SQL.provider_model_name`` precisely matches YAML ``provider_model``
   when ``provider_config_key`` is absent.
3. Filename matching, fuzzy / case-insensitive matching, and
   cross-provider fallback are forbidden.

This loader is intentionally read-only: it does not touch SQL. Callers
combine the loader output with ``model_config`` rows (or with the inline ``Settings.image_models_inline`` catalog) at the
registry layer.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

import yaml

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.services.image_yaml_signature import (
    YamlSignature,
    compute_yaml_signature,
    is_image_model_yaml,
)

# Allowed top-level keys; unknown keys must fail-fast.
_ALLOWED_TOP_LEVEL_KEYS: frozenset[str] = frozenset(
    {
        "model_id",
        "provider_model",
        "domain",
        "capabilities",
        "default_params",
        "size_constraints",
        "constraints",
        "limits",
        "notes",
    }
)

# Small-scope local constants. The loader keeps `domain` schema
# values and on-disk directory names co-located here so future readers
# do not have to grep for stringly-typed values across the loader. These
# are intentionally module-local; promoting them to a global constants
# module would couple unrelated subsystems to YAML directory layout.
_MODEL_CATALOG_DIR_NAME: str = "models"
_YAML_SUFFIXES: frozenset[str] = frozenset({".yaml", ".yml"})
_PRICING_YAML_SUFFIX: str = "_pricing.yaml"
_IMAGE_DOMAIN: str = "image"
# Domain directory names allowed under ``app/providers/<domain>/<provider>/``.
# Used both for guidance and for the fallback "this looks like a domain
# dir" branch in the dual-layout scanner.
_PROVIDER_DOMAIN_DIR_NAMES: frozenset[str] = frozenset({"llm", "image", "video"})


_REQUIRED_KEYS: tuple[str, ...] = (
    "model_id",
    "provider_model",
    "domain",
    "capabilities",
    "default_params",
)


@dataclass(slots=True, frozen=True)
class YamlImageModelEntry:
    """One parsed YAML model entry, keyed by ``provider`` + ``model_id``.

    The loader returns a list of these entries to the caller; the
    registry decides how to merge them with the SQL-side ``model_config``
    truth source.

    :ivar provider: provider subdomain the file lives under (derived
        from path, not from YAML body).
    :ivar model_id: YAML ``model_id`` field, used for priority-1 match
        against ``SQL.provider_config_key``.
    :ivar provider_model: YAML ``provider_model`` field, used for
        priority-2 match against ``SQL.provider_model_name``.
    :ivar domain: YAML ``domain`` field; always ``image`` for the image
        domain (other domains are out of scope until they ship).
    :ivar capabilities: parsed ``RouteCapabilityEnum`` values.
    :ivar default_params: vendor-side parameter defaults.
    :ivar size_constraints: optional dimension surface descriptor.
    :ivar constraints: optional auxiliary constraints
        (``max_n`` / ``supports_mask``).
    :ivar notes: optional free-form multi-line YAML ``notes`` block. The
        loader does not interpret its contents; it is a human-authored
        contract (prompt rules, mode semantics, group-output behaviour,
        etc.) that downstream surfaces — notably the public capability
        detail endpoints — pass through verbatim so internal agents can
        read it without opening the YAML file.
    :ivar source_path: filesystem path to the YAML file, kept for
        diagnostics.
    """

    provider: ProviderEnum
    model_id: str
    provider_model: str
    domain: str
    capabilities: frozenset[RouteCapabilityEnum]
    default_params: dict[str, Any]
    size_constraints: dict[str, Any] | None
    constraints: dict[str, Any] | None
    source_path: Path
    notes: str | None = None


class YamlImageModelLoaderError(ValueError):
    """Raised when YAML files violate the schema or duplication rules."""


class YamlImageModelLoader:
    """Read provider subdomain YAML catalogs into entries.

    Provider subdomains live under
    ``app/providers/{llm,image,video}/<provider>/models/*.yaml``.
    The loader supports BOTH layouts so callers can keep pointing
    ``providers_root`` at ``app/providers`` and unit tests that fabricate
    a flat ``<root>/<provider>/models/*.yaml`` layout under ``tmp_path``
    keep working unchanged.

    Layout precedence when scanning ``providers_root``:

    1. If a top-level entry name matches a known ``ProviderEnum`` value
       (legacy / test layout), treat it directly as a provider dir.
    2. Otherwise, treat the entry as a domain dir
       (``llm`` / ``image`` / ``video``) and iterate its children
       looking for ``ProviderEnum`` matches.

    Unknown directories are ignored at every level so docs-only
    subdomains and future placeholders never break the scan, but any
    YAML file that opts into the schema must comply.
    """

    def __init__(self, providers_root: Path) -> None:
        """
        :param providers_root: filesystem root containing either
            ``<provider>/models/*.yaml`` (legacy / test layout) or
            ``<domain>/<provider>/models/*.yaml`` (domain
            layout). Typically ``app/providers`` in production.
        """
        self._providers_root = providers_root
        # P2 hot reload state: ``load_all`` keeps the parsed entries
        # keyed by the model-YAML signature so repeated scans without
        # on-disk changes are cheap. ``None`` (rather than ``()``)
        # forces the first call to miss the cache; the empty tuple is
        # a legitimate "no YAML files" signature once initialised.
        self._cached_signature: YamlSignature | None = None
        self._cached_entries: list[YamlImageModelEntry] | None = None

    def load_all(self) -> list[YamlImageModelEntry]:
        """Scan every provider subdomain and return parsed entries.

        Duplicate ``model_id`` or ``provider_model`` within the same
        provider subdomain raises ``YamlImageModelLoaderError`` to
        surface broken catalogs at startup. Same-provider directories
        appearing in BOTH the legacy flat layout and the domain
        layout under ``providers_root`` raise the same error
        (dual-layout fail-fast guard).

        P2 hot reload: the parsed list is cached by the model-YAML
        signature. Editing / adding / removing a ``<model>.yaml``
        invalidates the cache on the next call, so callers
        (registry, composition root) read fresh data without
        restarting the process. Pricing sidecars are excluded from
        this signature -- they have their own loader / cache.
        """
        if not self._providers_root.is_dir():
            return []

        current_signature = compute_yaml_signature(
            self._providers_root, predicate=is_image_model_yaml
        )
        if self._cached_entries is not None and self._cached_signature == current_signature:
            return self._cached_entries

        provider_dirs_by_provider = self._collect_provider_dirs()
        entries: list[YamlImageModelEntry] = []
        for provider, dirs in sorted(
            provider_dirs_by_provider.items(), key=lambda item: item[0].value
        ):
            # ``_collect_provider_dirs`` already enforces the
            # single-layout invariant; ``dirs`` therefore has length 1.
            entries.extend(self._load_provider(provider=provider, provider_dir=dirs[0]))
        self._cached_signature = current_signature
        self._cached_entries = entries
        return entries

    def load_for_provider(self, provider: ProviderEnum) -> list[YamlImageModelEntry]:
        """Load YAML entries for a single provider subdomain.

        :raises YamlImageModelLoaderError: when the subdomain ships
            invalid YAML, declares duplicate ``model_id`` /
            ``provider_model``, or appears in BOTH the legacy flat
            layout and the domain layout simultaneously.
        """
        provider_dir = self._resolve_provider_dir(provider)
        return self._load_provider(provider=provider, provider_dir=provider_dir)

    def _resolve_provider_dir(self, provider: ProviderEnum) -> Path:
        """Find the on-disk provider directory across legacy / domain layouts.

        Same-provider directories appearing in BOTH layouts raise
        ``YamlImageModelLoaderError`` (dual-layout fail-fast).
        """
        if not self._providers_root.is_dir():
            # Keep historical behavior: callers receive an empty result
            # via ``_load_provider`` rather than an error when the
            # whole providers root is missing (e.g. unit fixtures).
            return self._providers_root / provider.value

        candidates = self._collect_candidate_dirs(provider)
        if not candidates:
            return self._providers_root / provider.value
        if len(candidates) > 1:
            raise YamlImageModelLoaderError(self._format_dual_layout_error(provider, candidates))
        return candidates[0]

    def _collect_provider_dirs(self) -> dict[ProviderEnum, list[Path]]:
        """Index provider directories by ``ProviderEnum`` across layouts.

        Raises ``YamlImageModelLoaderError`` when the same provider has
        more than one on-disk directory (legacy flat + domain), so
        accidental double-staging is surfaced at startup.
        """
        index: dict[ProviderEnum, list[Path]] = {}
        for entry in sorted(self._providers_root.iterdir()):
            if not entry.is_dir():
                continue
            try:
                provider = ProviderEnum(entry.name)
            except ValueError:
                # Treat as a domain dir under the domain layout. This is
                # the image-domain loader, so only ``image/`` is in
                # scope; sibling domains such as ``video/`` may contain
                # YAML files with the same provider enum names and must
                # not be parsed here.
                if entry.name != _IMAGE_DOMAIN:
                    continue
                for child in self._iter_domain_provider_dirs(entry):
                    try:
                        domain_provider = ProviderEnum(child.name)
                    except ValueError:
                        continue
                    if self._has_model_catalog(child):
                        index.setdefault(domain_provider, []).append(child)
                continue
            if self._has_model_catalog(entry):
                index.setdefault(provider, []).append(entry)

        for provider, dirs in index.items():
            if len(dirs) > 1:
                raise YamlImageModelLoaderError(self._format_dual_layout_error(provider, dirs))
        return index

    def _collect_candidate_dirs(self, provider: ProviderEnum) -> list[Path]:
        """Return all on-disk directories that match ``provider``.

        Sorted for deterministic error messages; empty when the
        provider has no on-disk subdomain yet.
        """
        candidates: list[Path] = []
        direct = self._providers_root / provider.value
        if direct.is_dir() and self._has_model_catalog(direct):
            candidates.append(direct)
        for domain_dir in sorted(self._providers_root.iterdir()):
            if not domain_dir.is_dir():
                continue
            if domain_dir.name != _IMAGE_DOMAIN:
                continue
            try:
                ProviderEnum(domain_dir.name)
            except ValueError:
                pass
            else:
                # Domain dir name happens to match a known provider;
                # already accounted for via the direct branch above.
                continue
            nested = domain_dir / provider.value
            if nested.is_dir() and self._has_model_catalog(nested):
                candidates.append(nested)
        return candidates

    @staticmethod
    def _has_model_catalog(provider_dir: Path) -> bool:
        """Whether ``provider_dir`` participates in image YAML loading.

        The image-domain loader scans ``app/providers`` broadly so it can
        support both legacy flat fixtures and the
        ``<domain>/<provider>/models`` layout. LLM provider packages
        (for example ``app/providers/llm/anthropic``) do not ship an
        image ``models/`` catalog and must not participate in duplicate
        detection. This keeps the dual-layout fail-fast guard focused on real
        YAML catalogs: a stale ``app/providers/anthropic`` directory on
        a Windows checkout should not prevent image APIs from starting,
        while a stale ``app/providers/azure_openai/models`` directory
        still fails fast.
        """
        return (provider_dir / _MODEL_CATALOG_DIR_NAME).is_dir()

    @staticmethod
    def _format_dual_layout_error(provider: ProviderEnum, dirs: list[Path]) -> str:
        sorted_dirs = sorted(str(p) for p in dirs)
        # Sorted for stable error text across CPython hash seeds; the
        # set membership itself is enforced by ``_PROVIDER_DOMAIN_DIR_NAMES``
        # at the source of truth so the error message and the loader
        # never disagree on the legal domain names.
        domain_names = ",".join(sorted(_PROVIDER_DOMAIN_DIR_NAMES))
        return (
            f"provider '{provider.value}' has more than one on-disk "
            f"subdomain directory ({sorted_dirs}); the legacy flat "
            f"layout 'app/providers/<provider>/' and the domain "
            f"layout 'app/providers/{{{domain_names}}}/<provider>/' "
            f"must not coexist for the same provider"
        )

    @staticmethod
    def _iter_domain_provider_dirs(domain_dir: Path) -> list[Path]:
        provider_dirs: list[Path] = []
        for child in sorted(domain_dir.iterdir()):
            if not child.is_dir():
                continue
            try:
                ProviderEnum(child.name)
            except ValueError:
                continue
            provider_dirs.append(child)
        return provider_dirs

    def _load_provider(
        self,
        *,
        provider: ProviderEnum,
        provider_dir: Path,
    ) -> list[YamlImageModelEntry]:
        models_dir = provider_dir / _MODEL_CATALOG_DIR_NAME
        if not models_dir.is_dir():
            return []
        seen_model_ids: dict[str, Path] = {}
        seen_provider_models: dict[str, Path] = {}
        entries: list[YamlImageModelEntry] = []
        for path in sorted(models_dir.iterdir()):
            if path.suffix not in _YAML_SUFFIXES or not path.is_file():
                continue
            if path.name.endswith(_PRICING_YAML_SUFFIX):
                continue
            entry = _parse_yaml_file(provider=provider, path=path)
            if entry.model_id in seen_model_ids:
                raise YamlImageModelLoaderError(
                    f"duplicate model_id '{entry.model_id}' in provider '{provider.value}': "
                    f"first defined at {seen_model_ids[entry.model_id]}, again at {path}"
                )
            if entry.provider_model in seen_provider_models:
                raise YamlImageModelLoaderError(
                    f"duplicate provider_model '{entry.provider_model}' in provider "
                    f"'{provider.value}': first at {seen_provider_models[entry.provider_model]}, "
                    f"again at {path}"
                )
            seen_model_ids[entry.model_id] = path
            seen_provider_models[entry.provider_model] = path
            entries.append(entry)
        return entries


def _parse_yaml_file(*, provider: ProviderEnum, path: Path) -> YamlImageModelEntry:
    try:
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise YamlImageModelLoaderError(f"failed to parse YAML at {path}: {exc}") from exc
    if not isinstance(raw, Mapping):
        raise YamlImageModelLoaderError(
            f"YAML at {path} must decode to a mapping; got {type(raw).__name__}"
        )

    unknown = set(raw.keys()) - _ALLOWED_TOP_LEVEL_KEYS
    if unknown:
        raise YamlImageModelLoaderError(
            f"YAML at {path} has unknown top-level keys: {sorted(unknown)}; "
            f"allowed keys are {sorted(_ALLOWED_TOP_LEVEL_KEYS)}"
        )

    missing = [key for key in _REQUIRED_KEYS if key not in raw]
    if missing:
        raise YamlImageModelLoaderError(f"YAML at {path} is missing required key(s): {missing}")

    model_id = _require_str(raw, "model_id", path)
    provider_model = _require_str(raw, "provider_model", path)
    domain = _require_str(raw, "domain", path)
    if domain != _IMAGE_DOMAIN:
        raise YamlImageModelLoaderError(
            f"YAML at {path} has unsupported domain '{domain}'; only "
            f"'{_IMAGE_DOMAIN}' is supported in this round of governance"
        )

    capabilities_raw = raw["capabilities"]
    if not isinstance(capabilities_raw, list) or not capabilities_raw:
        raise YamlImageModelLoaderError(f"YAML at {path} 'capabilities' must be a non-empty list")
    parsed_capabilities: list[RouteCapabilityEnum] = []
    for entry in capabilities_raw:
        try:
            cap = RouteCapabilityEnum(entry)
        except ValueError as exc:
            raise YamlImageModelLoaderError(
                f"YAML at {path} declares unknown capability '{entry}'"
            ) from exc
        if cap == RouteCapabilityEnum.IMAGE_VISION:
            raise YamlImageModelLoaderError(
                f"YAML at {path} declares 'image_vision' which is unsupported in "
                f"the image YAML round; vision is not supported yet"
            )
        parsed_capabilities.append(cap)

    default_params = raw["default_params"]
    if not isinstance(default_params, Mapping):
        raise YamlImageModelLoaderError(f"YAML at {path} 'default_params' must be a mapping")

    size_constraints = raw.get("size_constraints")
    if size_constraints is not None and not isinstance(size_constraints, Mapping):
        raise YamlImageModelLoaderError(
            f"YAML at {path} 'size_constraints' must be a mapping or absent"
        )

    constraints = raw.get("constraints")
    if constraints is not None and not isinstance(constraints, Mapping):
        raise YamlImageModelLoaderError(f"YAML at {path} 'constraints' must be a mapping or absent")

    notes_raw = raw.get("notes")
    if notes_raw is not None and not isinstance(notes_raw, str):
        # ``notes`` is intentionally free-form multi-line text (prompt
        # contracts, mode semantics, etc.). YAML can decode block scalars
        # into other shapes when authors get the indentation wrong; fail
        # fast so the surface stays string-typed for the public API.
        raise YamlImageModelLoaderError(
            f"YAML at {path} 'notes' must be a string or absent; got {type(notes_raw).__name__}"
        )
    notes: str | None = notes_raw if notes_raw else None

    return YamlImageModelEntry(
        provider=provider,
        model_id=model_id,
        provider_model=provider_model,
        domain=domain,
        capabilities=frozenset(parsed_capabilities),
        default_params=dict(default_params),
        size_constraints=dict(size_constraints) if size_constraints is not None else None,
        constraints=dict(constraints) if constraints is not None else None,
        source_path=path,
        notes=notes,
    )


def _require_str(raw: Mapping[str, Any], key: str, path: Path) -> str:
    value = raw.get(key)
    if not isinstance(value, str) or not value.strip():
        raise YamlImageModelLoaderError(f"YAML at {path} field '{key}' must be a non-empty string")
    return value
