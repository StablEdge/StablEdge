"""Layout of the Me core data directory (alignment draft §3.1)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from stabledge_mh.lite.constants import (
    CONFIG_FILE_NAME,
    CORE_DB_FILE_NAME,
    CORE_LOCK_FILE_NAME,
    DATA_DIR_NAME,
    FILES_DIR_NAME,
    LOGS_DIR_NAME,
    PROVIDERS_DIR_NAME,
    SECRETS_DIR_NAME,
    TOKENS_FILE_NAME,
    TRUST_FILE_NAME,
)


class DataDirUnavailableError(Exception):
    """The data directory cannot be created or written (exit code 2)."""


@dataclass(frozen=True, slots=True)
class LiteDataDir:
    """Resolved paths below ``--data-dir``."""

    root: Path

    @property
    def config_file(self) -> Path:
        return self.root / CONFIG_FILE_NAME

    @property
    def providers_dir(self) -> Path:
        return self.root / PROVIDERS_DIR_NAME

    @property
    def data_dir(self) -> Path:
        return self.root / DATA_DIR_NAME

    @property
    def core_db(self) -> Path:
        return self.data_dir / CORE_DB_FILE_NAME

    @property
    def lock_file(self) -> Path:
        return self.data_dir / CORE_LOCK_FILE_NAME

    @property
    def trust_file(self) -> Path:
        return self.data_dir / TRUST_FILE_NAME

    @property
    def files_dir(self) -> Path:
        return self.root / FILES_DIR_NAME

    @property
    def logs_dir(self) -> Path:
        return self.root / LOGS_DIR_NAME

    @property
    def secrets_dir(self) -> Path:
        return self.root / SECRETS_DIR_NAME

    @property
    def tokens_file(self) -> Path:
        return self.secrets_dir / TOKENS_FILE_NAME

    def ensure(self) -> None:
        """Create the directory tree and check it is writable.

        :raises DataDirUnavailableError: when any directory cannot be created
            or the root is not writable by the current user.
        """
        try:
            for directory in (
                self.root,
                self.providers_dir,
                self.data_dir,
                self.files_dir,
                self.logs_dir,
            ):
                directory.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise DataDirUnavailableError(f"cannot create data directory: {exc}") from exc
        if not os.access(self.root, os.W_OK) or not os.access(self.data_dir, os.W_OK):
            raise DataDirUnavailableError("data directory is not writable")


def resolve_data_dir(raw: str) -> LiteDataDir:
    """Expand ``~`` and make the path absolute (no existence check)."""
    return LiteDataDir(root=Path(raw).expanduser().resolve())


__all__ = ["DataDirUnavailableError", "LiteDataDir", "resolve_data_dir"]
