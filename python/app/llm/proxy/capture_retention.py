"""模型请求记录（`<config_dir>/logs/llm-captures`）的容量上限。

每轮全量上下文都会落一份 JSON，开着记录跑几天就能到几个 GB。写完一轮后检查一次：
线程目录总大小超过 `MAX_CAPTURE_BYTES`、或线程目录数超过 `MAX_CAPTURE_THREADS` 时，
按目录修改时间从旧到新删整条线程的记录，正在写的线程不删。只删目录名合法、在 `out_dir` 里的子目录，
不跟随链接。检查最多每 `PRUNE_INTERVAL_SECONDS` 秒一次，避免每轮都把整个目录遍历一遍。
"""

from __future__ import annotations

import logging
import shutil
import threading
import time
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)

MAX_CAPTURE_BYTES = 1024 * 1024 * 1024
MAX_CAPTURE_THREADS = 200
PRUNE_INTERVAL_SECONDS = 60.0

_lock = threading.Lock()
_last_prune: float | None = None


@dataclass(frozen=True)
class PruneResult:
    removed: int
    freed_bytes: int
    remaining_bytes: int


def _tree_bytes(path: Path) -> int:
    total = 0
    for item in path.rglob("*"):
        try:
            if item.is_file() and not item.is_symlink():
                total += item.stat().st_size
        except OSError:
            continue
    return total


def _thread_dirs(out_dir: Path) -> list[tuple[float, Path, int]]:
    rows: list[tuple[float, Path, int]] = []
    try:
        entries = list(out_dir.iterdir())
    except OSError:
        return rows
    for entry in entries:
        try:
            if entry.is_symlink() or not entry.is_dir():
                continue
            rows.append((entry.stat().st_mtime, entry, _tree_bytes(entry)))
        except OSError:
            continue
    rows.sort(key=lambda row: (row[0], row[1].name))
    return rows


def prune_captures(
    out_dir: Path,
    keep: Path | None,
    *,
    max_bytes: int | None = None,
    max_threads: int | None = None,
) -> PruneResult:
    """超过任一上限时从最旧的线程目录删起，直到两个上限都满足或只剩 `keep`。上限缺省取模块常量。"""
    max_bytes = MAX_CAPTURE_BYTES if max_bytes is None else max_bytes
    max_threads = MAX_CAPTURE_THREADS if max_threads is None else max_threads
    rows = _thread_dirs(out_dir)
    total = sum(size for _, _, size in rows)
    count = len(rows)
    removed = 0
    freed = 0
    keep_name = keep.name if keep is not None else None
    for _, path, size in rows:
        if total <= max_bytes and count <= max_threads:
            break
        if path.name == keep_name:
            continue
        try:
            shutil.rmtree(path)
        except OSError:
            logger.warning("Failed to remove old LLM capture directory", exc_info=True)
            continue
        total -= size
        count -= 1
        removed += 1
        freed += size
    if removed:
        logger.info("LLM captures pruned: removed=%d freed_bytes=%d remaining_bytes=%d", removed, freed, total)
    return PruneResult(removed=removed, freed_bytes=freed, remaining_bytes=total)


def maybe_prune(out_dir: Path, keep: Path | None) -> PruneResult | None:
    """写完一轮后调用；距上次检查不到 `PRUNE_INTERVAL_SECONDS` 时跳过。失败只记日志。"""
    global _last_prune
    now = time.monotonic()
    with _lock:
        if _last_prune is not None and now - _last_prune < PRUNE_INTERVAL_SECONDS:
            return None
        _last_prune = now
    try:
        return prune_captures(out_dir, keep)
    except Exception:
        logger.warning("LLM capture pruning failed", exc_info=True)
        return None


def reset_throttle() -> None:
    """测试用：让下一次 `maybe_prune` 立即检查。"""
    global _last_prune
    with _lock:
        _last_prune = None
