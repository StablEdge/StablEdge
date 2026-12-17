"""Retired provider types of the Me core and what they are read as.

``data/legacy_provider_types.yaml`` maps each retired type to a preset
connection; the connection's own type, address and auth style replace the
old type's built-in defaults. Applied while ``config.yaml`` is parsed, in
memory only (the file is never rewritten, ``key_ref`` values are untouched).
No vendor names in code: they live in the data file and in the presets.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

from stabledge_mh.infra.logging.logger import get_logger

logger = get_logger("model_hub.lite.legacy_types")

LEGACY_TYPES_FILE = Path(__file__).resolve().parent / "data" / "legacy_provider_types.yaml"
_SCHEMA_VERSION = 1


@dataclass(frozen=True, slots=True)
class LegacyTarget:
    """What one retired type is read as.

    :ivar type: the replacement provider type (the connection's type).
    :ivar preset: preset id given to entries that name none.
    :ivar connection: connection id given with ``preset``.
    :ivar base_url: the connection's address; ``None`` = none written.
    :ivar auth_style: the connection's auth style.
    :ivar base_urls: addresses written for the old type that the new type
        reaches under another path (old -> new, same origin), from the data file.
    """

    type: str
    preset: str
    connection: str
    base_url: str | None
    auth_style: str
    base_urls: tuple[tuple[str, str], ...] = ()

    def fill(self, config: dict[str, Any]) -> dict[str, Any]:
        """``config`` plus the connection's address / auth style where it has none.

        The entry's own values win, except an address listed in
        :attr:`base_urls`, which is read as its new form. The result is a new dict.
        """
        filled = dict(config)
        written = filled.get("base_url")
        if self.base_url and written in (None, ""):
            filled["base_url"] = self.base_url
        elif isinstance(written, str):
            moved = dict(self.base_urls).get(written.strip().rstrip("/"))
            if moved is not None:
                filled["base_url"] = moved
        # null meant "the old type's default", which the connection now states.
        if filled.get("auth_style") in (None, ""):
            filled["auth_style"] = self.auth_style
        return filled


@dataclass(frozen=True, slots=True)
class LegacyRef:
    """One row of the data file."""

    preset: str
    connection: str
    base_urls: tuple[tuple[str, str], ...] = ()


def _base_urls(raw: Any) -> tuple[tuple[str, str], ...]:
    if not isinstance(raw, dict):
        return ()
    return tuple(
        (old.strip().rstrip("/"), new.strip())
        for old, new in raw.items()
        if isinstance(old, str) and isinstance(new, str) and old.strip() and new.strip()
    )


def _read_table(path: Path) -> dict[str, LegacyRef]:
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        logger.warning("legacy provider types unreadable: %s", type(exc).__name__)
        return {}
    if not isinstance(data, dict) or data.get("schema_version") != _SCHEMA_VERSION:
        logger.warning("legacy provider types ignored: unknown schema_version")
        return {}
    table: dict[str, LegacyRef] = {}
    types = data.get("types")
    if not isinstance(types, dict):
        return table
    for old_type, target in types.items():
        if not isinstance(old_type, str) or not isinstance(target, dict):
            continue
        preset_id, connection_id = target.get("preset"), target.get("connection")
        if isinstance(preset_id, str) and isinstance(connection_id, str):
            table[old_type] = LegacyRef(
                preset_id, connection_id, _base_urls(target.get("base_urls"))
            )
    return table


@lru_cache(maxsize=1)
def legacy_table() -> dict[str, LegacyRef]:
    """``retired type -> preset connection`` as written in the data file."""
    return _read_table(LEGACY_TYPES_FILE)


def legacy_target(provider_type: str) -> LegacyTarget | None:
    """The replacement of ``provider_type``; ``None`` when it is not retired.

    A target whose preset or connection is missing (or itself retired) is
    ignored with a log line, so the entry is validated as written.
    """
    ref = legacy_table().get(provider_type)
    if ref is None:
        return None
    # Imported here: the preset loader imports the config loader, which calls us.
    from stabledge_mh.lite.provider_presets import preset_catalog

    preset = preset_catalog().preset(ref.preset)
    connection = preset.connection(ref.connection) if preset is not None else None
    if connection is None or connection.type in legacy_table():
        logger.warning(
            "legacy provider type %s: target %s/%s unavailable",
            provider_type,
            ref.preset,
            ref.connection,
        )
        return None
    return LegacyTarget(
        type=connection.type,
        preset=ref.preset,
        connection=ref.connection,
        base_url=connection.base_url or None,
        auth_style=connection.resolved_auth_style(),
        base_urls=ref.base_urls,
    )


__all__ = ["LEGACY_TYPES_FILE", "LegacyRef", "LegacyTarget", "legacy_table", "legacy_target"]
