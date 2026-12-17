"""Credential sources: ``key_ref`` -> secret, kept only in memory (§3.3).

* (b) host injection: stdin at startup plus ``PUT/DELETE /v1/config/credentials``
  at runtime (:class:`InjectedCredentialStore`). Used by the Me desktop.
* (a) system keychain via ``keyring`` (:class:`KeyringCredentialSource`),
  for pip / docker stand-alone runs. ``keyring`` is an optional dependency
  (extra ``me``); the module imports it lazily.

:class:`CredentialBroker` asks injection first, then the keychain (only when
enabled), and caches keychain hits in memory for the life of the process.
"""

from __future__ import annotations

import threading
from typing import Protocol

from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.constants import KEYRING_SERVICE_NAME

logger = get_logger("model_hub.lite.credentials")


class CredentialSource(Protocol):
    def get(self, key_ref: str) -> str | None: ...


class InjectedCredentialStore:
    """Secrets handed over by the host. Never written to disk, never echoed."""

    def __init__(self, initial: dict[str, str] | None = None) -> None:
        self._lock = threading.Lock()
        self._secrets: dict[str, str] = dict(initial or {})

    def get(self, key_ref: str) -> str | None:
        with self._lock:
            return self._secrets.get(key_ref)

    def put_many(self, secrets: dict[str, str]) -> list[str]:
        with self._lock:
            self._secrets.update(secrets)
        return sorted(secrets)

    def delete_many(self, key_refs: list[str]) -> list[str]:
        removed: list[str] = []
        with self._lock:
            for key_ref in key_refs:
                if self._secrets.pop(key_ref, None) is not None:
                    removed.append(key_ref)
        return sorted(removed)

    def known_refs(self) -> frozenset[str]:
        with self._lock:
            return frozenset(self._secrets)

    def __repr__(self) -> str:  # pragma: no cover - keeps secrets out of logs
        return f"InjectedCredentialStore({len(self._secrets)} refs)"


class KeyringUnavailableError(Exception):
    """``keyring`` is not installed (install the ``me`` extra)."""


class KeyringCredentialSource:
    """System keychain: service ``stabledge-me-core``, username = the full ``key_ref``."""

    def __init__(self, service_name: str = KEYRING_SERVICE_NAME) -> None:
        self._service_name = service_name

    def get(self, key_ref: str) -> str | None:
        keyring = _import_keyring()
        try:
            value = keyring.get_password(self._service_name, key_ref)
        except Exception as exc:  # noqa: BLE001 - backend errors must not crash a request
            logger.warning("keychain read failed key_ref=%s error=%s", key_ref, type(exc).__name__)
            return None
        return value or None

    def set(self, key_ref: str, secret: str) -> None:
        _import_keyring().set_password(self._service_name, key_ref, secret)


def _import_keyring():  # type: ignore[no-untyped-def]
    try:
        import keyring
    except ImportError as exc:
        raise KeyringUnavailableError(
            "keyring is not installed; install model-hub with the 'me' extra"
        ) from exc
    return keyring


class CredentialBroker:
    def __init__(
        self,
        injected: InjectedCredentialStore,
        keychain: CredentialSource | None,
    ) -> None:
        self._injected = injected
        self._keychain = keychain
        self._cache_lock = threading.Lock()
        self._keychain_cache: dict[str, str] = {}

    @property
    def injected(self) -> InjectedCredentialStore:
        return self._injected

    def get(self, key_ref: str) -> str | None:
        secret = self._injected.get(key_ref)
        if secret is not None or self._keychain is None:
            return secret
        with self._cache_lock:
            cached = self._keychain_cache.get(key_ref)
        if cached is not None:
            return cached
        try:
            secret = self._keychain.get(key_ref)
        except KeyringUnavailableError:
            return None
        if secret is not None:
            with self._cache_lock:
                self._keychain_cache[key_ref] = secret
        return secret

    def has(self, key_ref: str) -> bool:
        return self.get(key_ref) is not None

    def forget_cached(self, key_refs: list[str]) -> None:
        with self._cache_lock:
            for key_ref in key_refs:
                self._keychain_cache.pop(key_ref, None)


__all__ = [
    "CredentialBroker",
    "CredentialSource",
    "InjectedCredentialStore",
    "KeyringCredentialSource",
    "KeyringUnavailableError",
]
