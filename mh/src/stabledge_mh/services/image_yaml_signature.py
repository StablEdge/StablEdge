"""Filesystem signature helpers for image-domain YAML hot reload.

P2 governance lets operators edit ``app/providers/image/<provider>/
models/<model>.yaml`` and ``<model>_pricing.yaml`` without restarting
the process. Hot reload works by snapshotting the matching files'
``(path, mtime_ns, size)`` triples on every read; when the snapshot
changes, the dependent caches (loaders, registry, adapter graph)
rebuild themselves.

This module owns:

* the predicate functions that decide which files participate in each
  signature (model YAML vs. pricing sidecar), so the loaders and the
  composition root agree on what counts as a YAML change;
* the deterministic :func:`compute_yaml_signature` helper that any
  caller can use to compare two filesystem snapshots without parsing
  YAML; and
* :func:`yaml_signature_cached`, the zero-arg cache decorator the
  composition root applies to ``get_image_model_registry_service`` /
  ``get_image_generation_application_service`` so the cached
  application graph is rebuilt only when the YAML root actually
  changes.

The design intentionally keeps filesystem inspection inside this
module: business services consume the cached results through stable
interfaces and never call ``Path.stat`` directly, satisfying the
governance rule that hot-reload bookkeeping must not leak into
business code.
"""

from __future__ import annotations

import functools
from pathlib import Path
from typing import Callable, TypeVar

# Model YAML files use plain ``.yaml`` / ``.yml`` suffixes. Pricing
# sidecars share the directory but end with ``_pricing.yaml``; the
# loader filters them out via :data:`IMAGE_PRICING_YAML_SUFFIX` below.
IMAGE_MODEL_YAML_SUFFIXES: frozenset[str] = frozenset({".yaml", ".yml"})

# Pricing sidecar suffix shared between the loader and the signature
# predicate. Kept here so the YAML schema, the loader, and the hot
# reload signature read the same literal from one place.
IMAGE_PRICING_YAML_SUFFIX: str = "_pricing.yaml"

# Filesystem signature shape: a sorted tuple of ``(path, mtime_ns,
# size)`` triples. Tuples are hashable and ``==``-comparable, which is
# all the caching layer needs.
YamlSignature = tuple[tuple[str, int, int], ...]


def is_image_pricing_yaml(path: Path) -> bool:
    """Return ``True`` when ``path`` is a pricing sidecar file.

    The loader / signature pair treats every file under the providers
    root that ends with ``_pricing.yaml`` as a pricing sidecar. Symlinks
    and non-files are rejected so ``stat`` never raises later in the
    pipeline.
    """
    return path.is_file() and path.name.endswith(IMAGE_PRICING_YAML_SUFFIX)


def is_image_model_yaml(path: Path) -> bool:
    """Return ``True`` when ``path`` is a model YAML (not a pricing sidecar).

    Mirrors the predicate inside :class:`YamlImageModelLoader`: any
    ``*.yaml`` / ``*.yml`` file that does NOT end in
    ``_pricing.yaml``. The single-source predicate keeps the signature
    matching the loader's notion of "model YAML" so cache
    invalidation never disagrees with the parse logic.
    """
    return (
        path.is_file()
        and path.suffix in IMAGE_MODEL_YAML_SUFFIXES
        and not path.name.endswith(IMAGE_PRICING_YAML_SUFFIX)
    )


def is_image_any_yaml(path: Path) -> bool:
    """Return ``True`` for either model or pricing YAML files.

    Used by the composition-root cache that owns the entire image
    application graph: any YAML edit -- model or pricing -- must
    invalidate the cached registry + adapter graph in lockstep so
    callers never observe a half-refreshed configuration.
    """
    return is_image_model_yaml(path) or is_image_pricing_yaml(path)


def compute_yaml_signature(
    root: Path,
    *,
    predicate: Callable[[Path], bool],
) -> YamlSignature:
    """Snapshot every matching YAML file under ``root`` for change detection.

    The result is a deterministic tuple of ``(path, mtime_ns, size)``
    triples sorted by path. Adding, removing, or modifying a file
    changes at least one element, so the caller can compare two
    snapshots with ``==`` and never miss an edit. Missing root
    directories degrade to an empty signature; callers handle the
    "no YAML available" case the same way they always did at startup.

    :param root: filesystem directory that holds the provider
        subdomains (``app/providers``).
    :param predicate: returns ``True`` for files that participate in
        the signature. Predicates live in this module so loaders and
        the composition root share the same definitions.
    :return: sorted tuple of ``(path, mtime_ns, size)`` triples.
    """
    if not root.is_dir():
        return ()
    triples: list[tuple[str, int, int]] = []
    for path in root.rglob("*"):
        if not predicate(path):
            continue
        try:
            stat = path.stat()
        except (FileNotFoundError, PermissionError):
            # A file that disappears mid-scan or is unreadable cannot
            # participate; skipping it keeps the signature stable
            # rather than raising during a request.
            continue
        triples.append((str(path), stat.st_mtime_ns, stat.st_size))
    triples.sort()
    return tuple(triples)


T = TypeVar("T")


def yaml_signature_cached(
    signature_fn: Callable[[], YamlSignature],
) -> Callable[[Callable[[], T]], Callable[[], T]]:
    """Zero-arg cache decorator that revalidates when YAML changes.

    Mirrors the surface area of :func:`functools.lru_cache` for the
    no-argument case so existing test code that calls
    ``decorated.cache_clear()`` keeps working. The decorator stores
    one value alongside its signature; on every call it asks
    ``signature_fn`` for the current signature, and only rebuilds the
    cached value when the signature has changed.

    The decorator deliberately exposes ``cache_clear`` only -- there
    is no ``cache_info`` parity, because the cache holds at most one
    entry and "size" / "maxsize" carry no useful meaning. Tests that
    need to read state should clear and rebuild.

    :param signature_fn: callable returning the current
        :data:`YamlSignature`. Captured once at decoration time; the
        decorator does not call it from inside the cached builder, so
        the builder is free to call the loader (which has its own
        signature cache) without producing a feedback loop.
    """

    def decorator(builder: Callable[[], T]) -> Callable[[], T]:
        cache: dict[str, object] = {"signature": None, "value": None}
        sentinel = object()

        @functools.wraps(builder)
        def wrapper() -> T:
            signature = signature_fn()
            cached_value = cache["value"]
            if cached_value is not sentinel and cached_value is not None:
                if cache["signature"] == signature:
                    return cached_value  # type: ignore[return-value]
            value = builder()
            cache["value"] = value
            cache["signature"] = signature
            return value

        def cache_clear() -> None:
            """Drop the cached value so the next call rebuilds.

            Used by tests that mutate ``Settings`` / dependency overrides
            and need a clean composition root.
            """
            cache["value"] = sentinel
            cache["signature"] = None

        # Match the public surface of ``functools.lru_cache``-decorated
        # callables so existing tests/scripts that call ``cache_clear``
        # do not need to change.
        wrapper.cache_clear = cache_clear  # type: ignore[attr-defined]
        return wrapper

    return decorator


__all__ = [
    "IMAGE_MODEL_YAML_SUFFIXES",
    "IMAGE_PRICING_YAML_SUFFIX",
    "YamlSignature",
    "compute_yaml_signature",
    "is_image_any_yaml",
    "is_image_model_yaml",
    "is_image_pricing_yaml",
    "yaml_signature_cached",
]
