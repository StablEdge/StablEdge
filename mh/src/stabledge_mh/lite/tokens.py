"""The two process-local tokens and the ``--secrets-stdin`` handshake (§6.1 / §6.2).

* call token: sidecar / TUI / third-party clients; model, file and usage-read routes;
* config token: host only; ``/v1/config/*``, usage deletion, shutdown.

With ``--secrets-stdin`` the host writes three UTF-8 lines (call token,
config token, ``{key_ref: secret}`` JSON) and keeps the pipe open; EOF
afterwards means the host is gone. Stand-alone runs keep generated tokens
in ``<data-dir>/secrets/tokens.json`` (owner-only).
"""

from __future__ import annotations

import json
import os
import queue
import secrets
import stat
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from stabledge_mh.lite.constants import (
    LITE_GENERATED_TOKEN_BYTES,
    LITE_SECRETS_STDIN_TIMEOUT_SECONDS,
    LITE_TOKEN_MAX_LENGTH,
    LITE_TOKEN_MIN_LENGTH,
)

_STDIN_SECRET_LINES = 3
_KEY_TOKENS_CALL = "call_token"
_KEY_TOKENS_CONFIG = "config_token"


class SecretsInvalidError(Exception):
    """Injected secrets are missing, malformed or late (exit code 4)."""


@dataclass(frozen=True, slots=True)
class LiteTokens:
    """Call / config token pair; never logged, never equal."""

    call_token: str
    config_token: str

    def __repr__(self) -> str:  # pragma: no cover - defensive, keeps tokens out of logs
        return "LiteTokens(call_token=***, config_token=***)"


@dataclass(frozen=True, slots=True)
class InjectedSecrets:
    """Everything the host passes over stdin at startup."""

    tokens: LiteTokens
    credentials: dict[str, str]

    def __repr__(self) -> str:  # pragma: no cover - defensive
        return f"InjectedSecrets(tokens=***, credentials={len(self.credentials)} refs)"


def validate_token(value: str, *, name: str) -> str:
    """Return ``value`` when it is 32-256 printable ASCII characters (no spaces)."""
    if not (LITE_TOKEN_MIN_LENGTH <= len(value) <= LITE_TOKEN_MAX_LENGTH):
        raise SecretsInvalidError(
            f"{name} must be {LITE_TOKEN_MIN_LENGTH}-{LITE_TOKEN_MAX_LENGTH} characters"
        )
    if not all(33 <= ord(ch) <= 126 for ch in value):
        raise SecretsInvalidError(f"{name} must be visible ASCII characters")
    return value


def build_tokens(call_token: str, config_token: str) -> LiteTokens:
    tokens = LiteTokens(
        call_token=validate_token(call_token, name="call token"),
        config_token=validate_token(config_token, name="config token"),
    )
    if secrets.compare_digest(tokens.call_token, tokens.config_token):
        raise SecretsInvalidError("call token and config token must differ")
    return tokens


def parse_credentials_line(line: str) -> dict[str, str]:
    """Parse the third stdin line: a JSON object of ``key_ref -> secret`` strings."""
    try:
        payload = json.loads(line)
    except json.JSONDecodeError as exc:
        raise SecretsInvalidError("credentials line is not valid JSON") from exc
    if not isinstance(payload, dict):
        raise SecretsInvalidError("credentials line must be a JSON object")
    result: dict[str, str] = {}
    for key_ref, secret in payload.items():
        if not isinstance(key_ref, str) or not isinstance(secret, str) or not secret:
            raise SecretsInvalidError("credentials entries must be non-empty strings")
        result[key_ref] = secret
    return result


class StdinChannel:
    """Background reader of the host pipe.

    Reads the three secret lines, then blocks until EOF and calls
    ``on_eof`` (host gone). Reading happens in a daemon thread so the
    10 second deadline and the EOF watch never block the event loop.
    """

    def __init__(self, stream: BinaryIO | None = None) -> None:
        self._stream = stream if stream is not None else sys.stdin.buffer
        self._lines: queue.Queue[bytes | None] = queue.Queue()
        self._eof = threading.Event()
        self._on_eof: Callable[[], None] | None = None
        self._lock = threading.Lock()
        self._thread = threading.Thread(target=self._run, name="lite-stdin", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        for _ in range(_STDIN_SECRET_LINES):
            line = self._stream.readline()
            if not line:
                self._lines.put(None)
                self._signal_eof()
                return
            self._lines.put(line)
        while True:
            chunk = self._stream.readline()
            if not chunk:
                break
        self._signal_eof()

    def _signal_eof(self) -> None:
        with self._lock:
            self._eof.set()
            callback = self._on_eof
        if callback is not None:
            callback()

    def read_secrets(
        self, timeout_seconds: float = LITE_SECRETS_STDIN_TIMEOUT_SECONDS
    ) -> InjectedSecrets:
        """Wait for the three lines; :class:`SecretsInvalidError` on timeout or bad data."""
        deadline = time.monotonic() + timeout_seconds
        lines: list[str] = []
        while len(lines) < _STDIN_SECRET_LINES:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise SecretsInvalidError("timed out waiting for secrets on stdin")
            try:
                raw = self._lines.get(timeout=remaining)
            except queue.Empty as exc:
                raise SecretsInvalidError("timed out waiting for secrets on stdin") from exc
            if raw is None:
                raise SecretsInvalidError("stdin closed before all secrets were read")
            try:
                lines.append(raw.decode("utf-8").rstrip("\r\n"))
            except UnicodeDecodeError as exc:
                raise SecretsInvalidError("secrets must be UTF-8") from exc
        return InjectedSecrets(
            tokens=build_tokens(lines[0], lines[1]),
            credentials=parse_credentials_line(lines[2]),
        )

    def reader_blocked(self) -> bool:
        """True while the daemon reader still sits in ``readline`` (the host keeps stdin open).

        Interpreter shutdown with a daemon thread blocked on the stdin
        buffer aborts the process (SIGABRT / exit 134 instead of the real
        exit code), so the CLI must leave with ``os._exit`` in that case.
        """
        return self._thread.is_alive() and not self._eof.is_set()

    def on_eof(self, callback: Callable[[], None]) -> None:
        """Register the host-gone callback (called at once if EOF already happened)."""
        with self._lock:
            self._on_eof = callback
            already = self._eof.is_set()
        if already:
            callback()


def load_or_create_standalone_tokens(path: Path) -> tuple[LiteTokens, bool]:
    """Read ``tokens.json`` or create it with two fresh tokens.

    :return: the tokens and whether they were created by this call.
    :raises SecretsInvalidError: when an existing file is malformed.
    """
    if path.is_file():
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise SecretsInvalidError(f"cannot read {path.name}") from exc
        if not isinstance(payload, dict):
            raise SecretsInvalidError(f"{path.name} must be a JSON object")
        stored = build_tokens(
            str(payload.get(_KEY_TOKENS_CALL, "")),
            str(payload.get(_KEY_TOKENS_CONFIG, "")),
        )
        return stored, False
    tokens = build_tokens(
        secrets.token_urlsafe(LITE_GENERATED_TOKEN_BYTES),
        secrets.token_urlsafe(LITE_GENERATED_TOKEN_BYTES),
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(
        {_KEY_TOKENS_CALL: tokens.call_token, _KEY_TOKENS_CONFIG: tokens.config_token},
        indent=2,
    )
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    fd = os.open(path, flags, stat.S_IRUSR | stat.S_IWUSR)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(body)
    return tokens, True


__all__ = [
    "InjectedSecrets",
    "LiteTokens",
    "SecretsInvalidError",
    "StdinChannel",
    "build_tokens",
    "load_or_create_standalone_tokens",
    "parse_credentials_line",
    "validate_token",
]
