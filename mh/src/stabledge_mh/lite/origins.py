"""Key -> origin trust of the Me core (alignment draft §4.6 "Key 绑定地址").

The Agent can edit ``config.yaml``; pointing a provider's ``base_url`` at
another server would hand the user's key to that server. ``data/trust.json``
(written only through config-token routes or the CLI, never by the Agent)
records which origins each ``key_ref`` may be sent to. The credential
resolver drops keys whose effective origin is not listed and
``/v1/config/status`` reports ``pending_trust`` so the host can ask the user.

File shape (unknown top-level keys, e.g. the plugin trust of the second
stage, are preserved on write)::

    {"schema_version": 1,
     "credential_origins": {"keychain:deepseek-1": ["https://api.deepseek.com"]}}
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from collections.abc import Iterable
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.config_loader import is_local_host
from stabledge_mh.lite.constants import ORIGINS_PER_KEY_MAX, TRUST_SCHEMA_VERSION

logger = get_logger("model_hub.lite.origins")

_DEFAULT_PORTS: dict[str, int] = {"http": 80, "https": 443}
_KEY_SCHEMA_VERSION = "schema_version"
_KEY_CREDENTIAL_ORIGINS = "credential_origins"
_CORRUPT_SUFFIX = ".corrupt"


class OriginInvalidError(ValueError):
    """An origin given by the host / CLI is not ``scheme://host[:port]``."""


class TrustLimitError(ValueError):
    """Adding the origins would exceed :data:`ORIGINS_PER_KEY_MAX` for one key."""


def _compose(scheme: str, host: str, port: int | None) -> str:
    rendered_host = f"[{host}]" if ":" in host else host
    if port is None or port == _DEFAULT_PORTS[scheme]:
        return f"{scheme}://{rendered_host}"
    return f"{scheme}://{rendered_host}:{port}"


def normalize_origin(raw: str) -> str:
    """Validate and normalise a user-approved origin.

    Lower-cases scheme and host, drops the default port and one trailing
    ``/``. Paths, queries, fragments, userinfo and wildcards are refused;
    ``http`` is only allowed for loopback / private addresses.

    :raises OriginInvalidError: with a message naming the problem.
    """
    text = raw.strip()
    if text.endswith("/"):
        text = text[:-1]
    if "*" in text:
        raise OriginInvalidError("wildcards are not supported")
    parsed = urlparse(text)
    scheme = parsed.scheme.lower()
    if scheme not in _DEFAULT_PORTS or not parsed.hostname:
        raise OriginInvalidError("must be an http(s) origin like 'https://api.example.com'")
    if parsed.username is not None or parsed.password is not None:
        raise OriginInvalidError("must not carry user information")
    if parsed.path or parsed.params or parsed.query or parsed.fragment:
        raise OriginInvalidError("only scheme, host and an optional port are allowed")
    try:
        port = parsed.port
    except ValueError as exc:
        raise OriginInvalidError("invalid port") from exc
    host = parsed.hostname.lower()
    if scheme == "http" and not is_local_host(host):
        raise OriginInvalidError("http is only allowed for loopback or private addresses")
    return _compose(scheme, host, port)


def origin_of_url(url: str) -> str | None:
    """Origin a request to ``url`` actually goes to, or ``None`` if unparsable."""
    parsed = urlparse(url.strip())
    scheme = parsed.scheme.lower()
    if scheme not in _DEFAULT_PORTS or not parsed.hostname:
        return None
    try:
        port = parsed.port
    except ValueError:
        return None
    return _compose(scheme, parsed.hostname.lower(), port)


def _parse_origins(document: dict[str, Any]) -> dict[str, frozenset[str]]:
    raw = document.get(_KEY_CREDENTIAL_ORIGINS)
    if not isinstance(raw, dict):
        return {}
    result: dict[str, frozenset[str]] = {}
    for key_ref, items in raw.items():
        if not isinstance(key_ref, str) or not isinstance(items, list):
            continue
        origins = {origin_of_url(item) for item in items if isinstance(item, str)}
        cleaned = frozenset(origin for origin in origins if origin)
        if cleaned:
            result[key_ref] = cleaned
    return result


class TrustStore:
    """``data/trust.json`` with change detection (the CLI may write it while serving).

    Reads are cheap (one ``stat`` per call); the file is re-read only when
    its mtime or size changed. A corrupt file trusts nothing (fail closed)
    and is moved aside on the next write.
    """

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()
        self._stamp: tuple[int, int] | None = None
        self._loaded = False
        self._corrupt = False
        self._document: dict[str, Any] = {}
        self._origins: dict[str, frozenset[str]] = {}

    @property
    def path(self) -> Path:
        return self._path

    def _file_stamp(self) -> tuple[int, int] | None:
        try:
            stat = self._path.stat()
        except FileNotFoundError:
            return None
        return stat.st_mtime_ns, stat.st_size

    def _refresh_locked(self) -> None:
        stamp = self._file_stamp()
        if self._loaded and stamp == self._stamp:
            return
        document: dict[str, Any] = {}
        corrupt = False
        if stamp is not None:
            try:
                parsed = json.loads(self._path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                parsed = None
            if isinstance(parsed, dict):
                document = parsed
            else:
                corrupt = True
                logger.warning("trust file is unreadable, trusting no origin: %s", self._path)
        self._document = document
        self._origins = _parse_origins(document)
        self._corrupt = corrupt
        self._stamp = stamp
        self._loaded = True

    def origins(self, key_ref: str) -> list[str]:
        with self._lock:
            self._refresh_locked()
            return sorted(self._origins.get(key_ref, frozenset()))

    def is_trusted(self, key_ref: str, origin: str) -> bool:
        with self._lock:
            self._refresh_locked()
            return origin in self._origins.get(key_ref, frozenset())

    def add(self, key_ref: str, origins: Iterable[str]) -> list[str]:
        """Append already-normalised origins; repeats are no-ops. Returns the full list.

        :raises TrustLimitError: when the key would exceed the per-key cap.
        """
        with self._lock:
            self._refresh_locked()
            merged = set(self._origins.get(key_ref, frozenset())) | set(origins)
            if len(merged) > ORIGINS_PER_KEY_MAX:
                raise TrustLimitError(f"at most {ORIGINS_PER_KEY_MAX} origins per key")
            if merged != self._origins.get(key_ref, frozenset()):
                self._write_locked(key_ref, frozenset(merged))
            return sorted(merged)

    def remove(self, key_ref: str, origins: Iterable[str]) -> list[str]:
        """Remove the listed origins (absent ones are ignored). Returns the remaining list."""
        with self._lock:
            self._refresh_locked()
            current = self._origins.get(key_ref, frozenset())
            remaining = current - set(origins)
            if remaining != current:
                self._write_locked(key_ref, remaining)
            return sorted(remaining)

    def _write_locked(self, key_ref: str, origins: frozenset[str]) -> None:
        updated = dict(self._origins)
        if origins:
            updated[key_ref] = origins
        else:
            updated.pop(key_ref, None)
        document = {} if self._corrupt else dict(self._document)
        document[_KEY_SCHEMA_VERSION] = TRUST_SCHEMA_VERSION
        document[_KEY_CREDENTIAL_ORIGINS] = {
            ref: sorted(items) for ref, items in sorted(updated.items())
        }
        self._path.parent.mkdir(parents=True, exist_ok=True)
        if self._corrupt and self._path.exists():
            aside = self._path.with_name(f"{self._path.name}{_CORRUPT_SUFFIX}-{int(time.time())}")
            os.replace(self._path, aside)
            logger.warning("moved unreadable trust file aside: %s", aside)
        payload = json.dumps(document, ensure_ascii=False, indent=2) + "\n"
        fd, temp_name = tempfile.mkstemp(prefix=".trust-", suffix=".tmp", dir=self._path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_name, self._path)
        except BaseException:
            Path(temp_name).unlink(missing_ok=True)
            raise
        self._document = document
        self._origins = updated
        self._corrupt = False
        self._stamp = self._file_stamp()


__all__ = [
    "OriginInvalidError",
    "TrustLimitError",
    "TrustStore",
    "normalize_origin",
    "origin_of_url",
]
