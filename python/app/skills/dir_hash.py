"""Skill 目录内容哈希：流式读取 + 按 stat 指纹缓存（Q-75）。

``compute_dir_hash`` 必须与宿主 Rust ``commands::skills::db::compute_dir_hash`` 逐字节一致：
对目录内所有普通文件按"相对路径（posix，正斜杠）"升序排序，逐个把
``relpath 字节 + b"\\0" + 文件字节 + b"\\0"`` 喂入哈希。目录不存在 / 为空 /
任一读取失败时返回空串（调用方据此保留旧 hash，不误报差异）。

结果只由内容与结构决定，与遍历顺序、绝对路径无关——因此同一 skill
在 sidecar bundle 内与 seed-copy 到用户目录后算出的 hash 相同。

文件内容按固定块流式读入，内存与单文件大小无关。单个 Skill 可达 5 万个文件，
注册表 reload 和 watcher 若每次都整读一遍代价太高，所以 ``cached_dir_hash``
按「相对路径 + 大小 + mtime」的指纹缓存结果；只改内容、不改大小和 mtime 的编辑
（例如保留时间戳的复制）会被缓存遮住，需要权威值时调用 ``compute_dir_hash``，
它同时刷新缓存。
"""

from __future__ import annotations

import hashlib
import stat
import threading
from collections import OrderedDict
from pathlib import Path

from app.skills.constants import SKILL_DIR_HASH_CACHE_MAX_ENTRIES, SKILL_DIR_HASH_READ_CHUNK_BYTES

# (relpath, 绝对路径, 字节数, mtime_ns)
_FileEntry = tuple[str, Path, int, int]

_CACHE: OrderedDict[str, tuple[str, str]] = OrderedDict()
# 注册表扫描（`skills.shared_async`）和 watcher 都在各自的线程里算哈希，缓存读写要互斥。
_CACHE_LOCK = threading.Lock()


def _regular_files(skill_dir: Path) -> list[_FileEntry]:
    """按 relpath 升序列出普通文件；口径与 ``Path.is_file`` 相同（跟随链接，stat 失败即跳过）。"""
    entries: list[_FileEntry] = []
    for path in skill_dir.rglob("*"):
        try:
            info = path.stat()
        except OSError:
            continue
        if stat.S_ISREG(info.st_mode):
            rel = path.relative_to(skill_dir).as_posix()
            entries.append((rel, path, info.st_size, info.st_mtime_ns))
    entries.sort(key=lambda entry: entry[0])
    return entries


def _hash_entries(entries: list[_FileEntry]) -> str:
    hasher = hashlib.sha256()
    for rel, path, _size, _mtime in entries:
        hasher.update(rel.encode("utf-8"))
        hasher.update(b"\x00")
        with path.open("rb") as handle:
            while chunk := handle.read(SKILL_DIR_HASH_READ_CHUNK_BYTES):
                hasher.update(chunk)
        hasher.update(b"\x00")
    return hasher.hexdigest()


def _stat_digest(entries: list[_FileEntry]) -> str:
    hasher = hashlib.sha256()
    for rel, _path, size, mtime in entries:
        hasher.update(f"{rel}\x00{size}\x00{mtime}\x00".encode())
    return hasher.hexdigest()


def _remember(key: str, fingerprint: str, value: str) -> None:
    with _CACHE_LOCK:
        _CACHE[key] = (fingerprint, value)
        _CACHE.move_to_end(key)
        while len(_CACHE) > SKILL_DIR_HASH_CACHE_MAX_ENTRIES:
            _CACHE.popitem(last=False)


def _cached(key: str, fingerprint: str) -> str | None:
    with _CACHE_LOCK:
        cached = _CACHE.get(key)
        if cached is None or cached[0] != fingerprint:
            return None
        _CACHE.move_to_end(key)
        return cached[1]


def _hash_dir(skill_dir: Path, *, use_cache: bool) -> str:
    try:
        if not skill_dir.is_dir():
            return ""
        entries = _regular_files(skill_dir)
        key = str(skill_dir)
        fingerprint = _stat_digest(entries)
        cached = _cached(key, fingerprint) if use_cache else None
        if cached is not None:
            return cached
        value = _hash_entries(entries)
    except OSError:
        return ""
    _remember(key, fingerprint, value)
    return value


def compute_dir_hash(skill_dir: Path) -> str:
    """整个 skill 目录内容的 sha256（十六进制小写），每次都读全部内容；顺带刷新缓存。"""
    return _hash_dir(skill_dir, use_cache=False)


def cached_dir_hash(skill_dir: Path) -> str:
    """同 :func:`compute_dir_hash`，但 stat 指纹未变时直接复用上次结果。"""
    return _hash_dir(skill_dir, use_cache=True)


def clear_dir_hash_cache() -> None:
    """清空缓存（测试用）。"""
    with _CACHE_LOCK:
        _CACHE.clear()
