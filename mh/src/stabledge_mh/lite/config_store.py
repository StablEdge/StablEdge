"""Current configuration, revision, hot reload and atomic writes (§3.4).

* The active :class:`LiteConfig` is swapped atomically; requests already
  running keep the object they started with.
* ``revision`` is the SHA-256 of the file bytes, so the desktop UI and the
  Agent (editing the file directly) share one optimistic-lock token.
* An invalid file never replaces a valid config: the previous one stays
  active and :meth:`ConfigStore.status` reports the issues with lines.
* Resource writes (:meth:`ConfigStore.mutate`) edit the parsed document and
  write it back in a canonical YAML form: keys keep their order, comments
  are not kept. Whole-document writes keep the text exactly as given.
* A call can pin one snapshot (:func:`pin_snapshot` in the call's
  context). Inside that context :attr:`ConfigStore.current` and
  :meth:`ConfigStore.snapshot` return the pinned one, so routing, keys,
  pricing and the usage row all use the config the call was checked against,
  whatever reload happens meanwhile.
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import tempfile
import threading
from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import yaml

from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.config_loader import ConfigParseResult, parse_config_text
from stabledge_mh.lite.config_model import EMPTY_CONFIG, ConfigIssue, LiteConfig
from stabledge_mh.lite.constants import CONFIG_DOCUMENT_MAX_BYTES, CONFIG_RELOAD_POLL_SECONDS

logger = get_logger("model_hub.lite.config")

_EMPTY_REVISION_SOURCE = b""


def compute_revision(content: bytes) -> str:
    return "sha256:" + hashlib.sha256(content).hexdigest()


class ConfigRevisionConflictError(Exception):
    def __init__(self, current_revision: str) -> None:
        super().__init__("config.yaml was changed by someone else")
        self.current_revision = current_revision


class ConfigDocumentInvalidError(Exception):
    def __init__(self, result: ConfigParseResult) -> None:
        super().__init__("config document is invalid")
        self.result = result


def dump_document(document: dict[str, Any]) -> str:
    """Canonical YAML of a config document (insertion order, block style, UTF-8)."""
    return yaml.safe_dump(
        document, sort_keys=False, allow_unicode=True, default_flow_style=False, width=1000
    )


@dataclass(frozen=True, slots=True)
class ConfigMutation:
    """Outcome of :meth:`ConfigStore.mutate`.

    :ivar result: validation of the new document (always valid here).
    :ivar revision: revision of the written file; for a dry run, the unchanged current one.
    """

    result: ConfigParseResult
    revision: str
    dry_run: bool


@dataclass(frozen=True, slots=True)
class ConfigSnapshot:
    """What is active right now plus the outcome of the last load attempt."""

    config: LiteConfig
    active_revision: str
    loaded_at: datetime
    file_revision: str
    file_valid: bool
    errors: tuple[ConfigIssue, ...] = ()
    warnings: tuple[ConfigIssue, ...] = ()


@dataclass(slots=True)
class _FileStamp:
    mtime_ns: int = -1
    size: int = -1


@dataclass(slots=True)
class _ReloadState:
    stamp: _FileStamp = field(default_factory=_FileStamp)


# (store, snapshot) pinned for the current call; other stores ignore it.
_PINNED: ContextVar[tuple[ConfigStore, ConfigSnapshot] | None] = ContextVar(
    "lite_config_pinned_snapshot", default=None
)


def pin_snapshot(store: ConfigStore, snapshot: ConfigSnapshot) -> object:
    """Make ``snapshot`` what ``store`` returns in the current context.

    Returns the token for :func:`unpin_snapshot`.
    """
    return _PINNED.set((store, snapshot))


def unpin_snapshot(token: object) -> None:
    _PINNED.reset(token)  # type: ignore[arg-type]


class ConfigStore:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._write_lock = threading.Lock()
        self._state = _ReloadState()
        now = datetime.now(timezone.utc)
        empty_revision = compute_revision(_EMPTY_REVISION_SOURCE)
        self._snapshot = ConfigSnapshot(
            config=EMPTY_CONFIG,
            active_revision=empty_revision,
            loaded_at=now,
            file_revision=empty_revision,
            file_valid=True,
        )

    @property
    def path(self) -> Path:
        return self._path

    @property
    def current(self) -> LiteConfig:
        return self.snapshot().config

    def snapshot(self) -> ConfigSnapshot:
        """The active snapshot, or the one pinned for the current call."""
        pinned = _PINNED.get()
        if pinned is not None and pinned[0] is self:
            return pinned[1]
        return self._snapshot

    # ----- reading -----
    def read_document(self) -> tuple[str, str]:
        """Return ``(text, revision)`` of the file as it is on disk now."""
        content = self._read_bytes()
        return content.decode("utf-8", errors="replace"), compute_revision(content)

    def _read_bytes(self) -> bytes:
        try:
            return self._path.read_bytes()
        except FileNotFoundError:
            return _EMPTY_REVISION_SOURCE

    def _stamp(self) -> _FileStamp:
        try:
            stat = self._path.stat()
        except FileNotFoundError:
            return _FileStamp()
        return _FileStamp(mtime_ns=stat.st_mtime_ns, size=stat.st_size)

    # ----- loading -----
    def reload(self) -> ConfigSnapshot:
        """Load the file; keep the previous config when the new one is invalid."""
        self._state.stamp = self._stamp()
        content = self._read_bytes()
        revision = compute_revision(content)
        if len(content) > CONFIG_DOCUMENT_MAX_BYTES:
            issue = ConfigIssue(
                path="", line=None, message="config.yaml is too large", rule="too_large"
            )
            return self._record_failure(revision, (issue,), ())
        try:
            text = content.decode("utf-8")
        except UnicodeDecodeError:
            issue = ConfigIssue(
                path="", line=None, message="config.yaml must be UTF-8", rule="encoding"
            )
            return self._record_failure(revision, (issue,), ())
        result = parse_config_text(text)
        if not result.valid or result.config is None:
            return self._record_failure(revision, tuple(result.errors), tuple(result.warnings))
        self._snapshot = ConfigSnapshot(
            config=result.config,
            active_revision=revision,
            loaded_at=datetime.now(timezone.utc),
            file_revision=revision,
            file_valid=True,
            warnings=tuple(result.warnings),
        )
        logger.info(
            "lite config loaded revision=%s providers=%d models=%d warnings=%d",
            revision[:19],
            len(result.config.providers),
            len(result.config.models),
            len(result.warnings),
        )
        return self._snapshot

    def _record_failure(
        self,
        revision: str,
        errors: tuple[ConfigIssue, ...],
        warnings: tuple[ConfigIssue, ...],
    ) -> ConfigSnapshot:
        previous = self._snapshot
        self._snapshot = ConfigSnapshot(
            config=previous.config,
            active_revision=previous.active_revision,
            loaded_at=previous.loaded_at,
            file_revision=revision,
            file_valid=False,
            errors=errors,
            warnings=warnings,
        )
        logger.warning(
            "lite config rejected; keeping previous revision=%s errors=%d",
            previous.active_revision[:19],
            len(errors),
        )
        return self._snapshot

    # ----- writing -----
    def write_document(self, text: str, *, expected_revision: str) -> ConfigSnapshot:
        """Validate, then atomically replace ``config.yaml`` and activate it.

        :raises ConfigRevisionConflictError: the file changed since ``expected_revision``.
        :raises ConfigDocumentInvalidError: the new text does not validate (nothing written).
        """
        result = parse_config_text(text)
        if not result.valid:
            raise ConfigDocumentInvalidError(result)
        content = text.encode("utf-8")
        with self._write_lock:
            current = compute_revision(self._read_bytes())
            if current != expected_revision:
                raise ConfigRevisionConflictError(current)
            self._atomic_write(content)
            return self.reload()

    def mutate(
        self,
        change: Callable[[dict[str, Any]], None],
        *,
        expected_revision: str | None,
        dry_run: bool = False,
    ) -> ConfigMutation:
        """Apply ``change`` to the parsed file, validate, then write (unless ``dry_run``).

        ``change`` edits the document in place and may raise to refuse; it runs
        under the write lock against the bytes on disk right now.

        :param expected_revision: ``None`` skips the check (creates); otherwise
            the file must still have this revision.
        :raises ConfigRevisionConflictError: the file changed since ``expected_revision``.
        :raises ConfigDocumentInvalidError: the current file cannot be edited, or
            the edited document does not validate (nothing written).
        """
        with self._write_lock:
            content = self._read_bytes()
            current = compute_revision(content)
            if expected_revision is not None and expected_revision != current:
                raise ConfigRevisionConflictError(current)
            document = _editable_document(content)
            change(document)
            text = dump_document(document)
            result = parse_config_text(text)
            if not result.valid:
                raise ConfigDocumentInvalidError(result)
            if dry_run:
                return ConfigMutation(result=result, revision=current, dry_run=True)
            data = text.encode("utf-8")
            self._atomic_write(data)
            self.reload()
            return ConfigMutation(result=result, revision=compute_revision(data), dry_run=False)

    def refresh(self) -> ConfigSnapshot:
        """Reload now if the file changed since the last load (reads before the poll)."""
        stamp = self._stamp()
        if stamp.mtime_ns != self._state.stamp.mtime_ns or stamp.size != self._state.stamp.size:
            return self.reload()
        return self._snapshot

    def _atomic_write(self, content: bytes) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(
            prefix=".config.", suffix=".tmp", dir=str(self._path.parent)
        )
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp_name, self._path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    # ----- hot reload -----
    async def watch(self, stop: asyncio.Event) -> None:
        """Poll the file stamp and reload on change until ``stop`` is set."""
        while not stop.is_set():
            try:
                await asyncio.wait_for(stop.wait(), timeout=CONFIG_RELOAD_POLL_SECONDS)
            except TimeoutError:
                pass
            if stop.is_set():
                return
            stamp = self._stamp()
            if stamp.mtime_ns != self._state.stamp.mtime_ns or stamp.size != self._state.stamp.size:
                await asyncio.to_thread(self.reload)


def _editable_document(content: bytes) -> dict[str, Any]:
    """The file as a mapping; refuse (with located issues) when it cannot be parsed."""
    if not content.strip():
        return {}
    try:
        text = content.decode("utf-8")
    except UnicodeDecodeError as exc:
        issue = ConfigIssue(
            path="", line=None, message="config.yaml must be UTF-8", rule="encoding"
        )
        raise ConfigDocumentInvalidError(ConfigParseResult(config=None, errors=[issue])) from exc
    try:
        document = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        raise ConfigDocumentInvalidError(parse_config_text(text)) from exc
    if document is None:
        return {}
    if not isinstance(document, dict):
        issue = ConfigIssue(path="", line=1, message="config.yaml must be a mapping", rule="type")
        raise ConfigDocumentInvalidError(ConfigParseResult(config=None, errors=[issue]))
    return document


__all__ = [
    "ConfigDocumentInvalidError",
    "ConfigMutation",
    "ConfigRevisionConflictError",
    "ConfigSnapshot",
    "ConfigStore",
    "compute_revision",
    "dump_document",
    "pin_snapshot",
    "unpin_snapshot",
]
