"""Skill directory watcher — content signatures, debounce and Host rescan.

Uses a lightweight asyncio polling approach (no external dependencies like
watchdog/watchfiles). The signature covers every regular file below
``skills_dir/user/`` rather than only SKILL.md mtimes, so script/resource edits
also invalidate the registry and Host registry hash.

A single Skill can ship up to 50 000 files / 1 GiB (Q-75), so the work per poll
is tiered, and none of it may run on the event loop thread:

* every poll stats only the top of the tree (``user/``, ``plugins/``, their
  children and grandchildren) -- adding / removing a Skill or editing its
  ``SKILL.md`` shows up within one poll;
* the full-tree stat fingerprint (path, size, mtime) runs when the top moved,
  while a change is debouncing, and otherwise on an interval spread out by the
  file count (:func:`_deep_scan_interval`);
* content hashes are recomputed per Skill directory only when that directory's
  stat fingerprint moved (:func:`app.skills.dir_hash.cached_dir_hash`);
* the uncached full-content safety net (edits that keep size and mtime) only
  runs while the whole tree stays under ``SKILL_WATCH_FULL_CHECK_MAX_FILES``.

Start with :func:`start_watcher`, stop with :func:`stop_watcher`.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
from collections.abc import Callable
from pathlib import Path

from app.skills.constants import SKILL_WATCH_DEBOUNCE_SECONDS as DEBOUNCE_SECONDS
from app.skills.constants import (
    SKILL_WATCH_DEEP_SCAN_MAX_INTERVAL_SECONDS as DEEP_SCAN_MAX_INTERVAL_SECONDS,
)
from app.skills.constants import SKILL_WATCH_FULL_CHECK_INTERVAL_SECONDS as FULL_CHECK_INTERVAL_SECONDS
from app.skills.constants import SKILL_WATCH_FULL_CHECK_MAX_FILES as FULL_CHECK_MAX_FILES
from app.skills.constants import SKILL_WATCH_POLL_INTERVAL_SECONDS as POLL_INTERVAL_SECONDS
from app.skills.constants import SKILL_WATCH_STAT_FILES_PER_SECOND as STAT_FILES_PER_SECOND
from app.skills.dir_hash import cached_dir_hash, compute_dir_hash

logger = logging.getLogger(__name__)

_WATCHED_ROOTS = ("user", "plugins")
# 顶层指纹看到的层数：根本身、Skill 目录（子项）、Skill 目录内的条目（孙项）。
_TOP_FINGERPRINT_DEPTH = 2

_task: asyncio.Task | None = None
_watched_dir: str = ""
_snapshot = ""
_on_change_callbacks: list[Callable[[], object]] = []


def on_skills_changed(callback: Callable[[], object]) -> None:
    """Register a callback invoked after auto-reload completes."""
    _on_change_callbacks.append(callback)


def _content_signature(skills_dir: str, trust_fingerprint: bool = False) -> str:
    """Return a deterministic signature for user and plugin-managed Skills.

    Hashed per Skill directory. With ``trust_fingerprint`` a directory whose stat
    fingerprint did not move reuses its cached hash; without it every file is read.
    Loose files directly under ``user/`` / ``plugins/`` (e.g. plugin ``.<id>.enabled``
    markers) are hashed as single-file entries.
    """
    hash_dir = cached_dir_hash if trust_fingerprint else compute_dir_hash
    digest = hashlib.sha256()
    for name in _WATCHED_ROOTS:
        root = Path(skills_dir) / name
        digest.update(name.encode() + b"\x00")
        try:
            children = sorted(root.iterdir(), key=lambda path: path.name) if root.is_dir() else []
        except OSError:
            children = []
        for child in children:
            digest.update(child.name.encode() + b"\x00")
            if child.is_dir():
                digest.update(hash_dir(child).encode())
            elif child.is_file():
                digest.update(_file_digest(child).encode())
            digest.update(b"\x00")
    return digest.hexdigest()


def _file_digest(path: Path) -> str:
    try:
        with path.open("rb") as handle:
            return hashlib.file_digest(handle, "sha256").hexdigest()
    except OSError:
        return ""


def _top_fingerprint(skills_dir: str) -> tuple[tuple[str, int, int], ...]:
    """Stat of each watched root, its children and grandchildren -- O(Skills), not O(files)."""
    entries: list[tuple[str, int, int]] = []
    pending = [(os.path.join(skills_dir, name), 0) for name in _WATCHED_ROOTS]
    while pending:
        path, depth = pending.pop()
        try:
            stat = os.stat(path)
        except OSError:
            continue
        entries.append((path, stat.st_size, stat.st_mtime_ns))
        if depth < _TOP_FINGERPRINT_DEPTH and os.path.isdir(path):
            try:
                names = os.listdir(path)
            except OSError:
                continue
            pending.extend((os.path.join(path, child), depth + 1) for child in names)
    entries.sort()
    return tuple(entries)


def _deep_scan_interval(file_count: int) -> float:
    """Seconds between full-tree stat scans: spread so the average stat rate stays in budget."""
    spread = file_count / STAT_FILES_PER_SECOND
    return min(max(spread, POLL_INTERVAL_SECONDS), DEEP_SCAN_MAX_INTERVAL_SECONDS)


def _stat_fingerprint(skills_dir: str) -> tuple[tuple[str, str, int, int], ...]:
    """Full-tree change detector over the same tree as :func:`_content_signature`."""
    entries: list[tuple[str, str, int, int]] = []
    for name in _WATCHED_ROOTS:
        for root, _dirs, files in os.walk(os.path.join(skills_dir, name)):
            for file_name in files:
                try:
                    stat = os.stat(os.path.join(root, file_name))
                except OSError:
                    continue
                entries.append((root, file_name, stat.st_size, stat.st_mtime_ns))
    entries.sort()
    return tuple(entries)


async def _request_host_rescan() -> None:
    from app.config import config
    from app.security_proxy import RustSecurityProxy
    from app.skills.install_service import SkillInstallService

    service = SkillInstallService(RustSecurityProxy(config.rust_security_url))
    await service.rescan()


async def _poll_loop(skills_dir: str) -> None:
    global _snapshot
    loop = asyncio.get_running_loop()
    top = await asyncio.to_thread(_top_fingerprint, skills_dir)
    fingerprint = await asyncio.to_thread(_stat_fingerprint, skills_dir)
    # 启动时 registry 刚 load 过，各 Skill 的目录哈希已在缓存里，不必再整读一遍。
    _snapshot = await asyncio.to_thread(_content_signature, skills_dir, True)
    last_full_check = last_deep_scan = loop.time()
    pending_signature: str | None = None
    pending_since = 0.0
    logger.info(
        "Skill watcher started — monitoring user and plugin content under %s",
        skills_dir,
    )

    try:
        while True:
            await asyncio.sleep(POLL_INTERVAL_SECONDS)
            try:
                current_top = await asyncio.to_thread(_top_fingerprint, skills_dir)
                now = loop.time()
                full_due = (
                    len(fingerprint) <= FULL_CHECK_MAX_FILES and now - last_full_check >= FULL_CHECK_INTERVAL_SECONDS
                )
                deep_due = now - last_deep_scan >= _deep_scan_interval(len(fingerprint))
                if current_top == top and pending_signature is None and not (full_due or deep_due):
                    continue
                top = current_top
                last_deep_scan = now
                current_fingerprint = await asyncio.to_thread(_stat_fingerprint, skills_dir)
                if current_fingerprint == fingerprint and pending_signature is None and not full_due:
                    continue
                fingerprint = current_fingerprint
                if full_due:
                    last_full_check = now
                current = await asyncio.to_thread(_content_signature, skills_dir, not full_due)
            except Exception:
                continue

            if current == _snapshot:
                pending_signature = None
                continue

            if pending_signature != current:
                pending_signature = current
                pending_since = now
                continue
            if now - pending_since < DEBOUNCE_SECONDS:
                continue

            logger.info("Skill content stabilized; reloading registry and requesting Host rescan")
            _snapshot = current
            pending_signature = None

            from app.skills.shared_async import shared_reload_async

            count = await shared_reload_async()
            logger.info("Registry reloaded: %d skills", count)
            try:
                await _request_host_rescan()
            except Exception as exc:
                logger.warning("Host skill rescan failed after reload: %s", exc)

            for cb in _on_change_callbacks:
                try:
                    cb()
                except Exception as e:
                    logger.warning("on_skills_changed callback error: %s", e)
    except asyncio.CancelledError:
        logger.info("Skill watcher stopped for %s/user/", skills_dir)


def start_watcher(skills_dir: str) -> None:
    """Start the background polling task.

    If a watcher is already running for a *different* directory, the old
    task is cancelled first so the new directory is monitored instead.
    """
    global _task, _watched_dir
    if not skills_dir:
        return

    if _task is not None and not _task.done():
        if _watched_dir == skills_dir:
            return
        _task.cancel()
        logger.info("Skill watcher switching from %s to %s", _watched_dir, skills_dir)

    _watched_dir = skills_dir
    try:
        loop = asyncio.get_running_loop()
        _task = loop.create_task(_poll_loop(skills_dir))
    except RuntimeError:
        logger.warning("No running event loop — skill watcher not started for %s", skills_dir)


def stop_watcher() -> None:
    """Cancel the background polling task."""
    global _task, _watched_dir
    if _task is not None:
        _task.cancel()
        _task = None
    _watched_dir = ""
