from __future__ import annotations

import hashlib
import os
from pathlib import Path

from app.skills import dir_hash
from app.skills.constants import SKILL_DIR_HASH_READ_CHUNK_BYTES
from app.skills.dir_hash import cached_dir_hash, clear_dir_hash_cache, compute_dir_hash


def _whole_read_hash(skill_dir: Path) -> str:
    """改前的整读口径，作为流式实现的对照。"""
    hasher = hashlib.sha256()
    files = sorted((path.relative_to(skill_dir).as_posix(), path) for path in skill_dir.rglob("*") if path.is_file())
    for rel, path in files:
        hasher.update(rel.encode("utf-8") + b"\x00" + path.read_bytes() + b"\x00")
    return hasher.hexdigest()


def _make_skill(root: Path) -> Path:
    skill_dir = root / "FAKE-1"
    (skill_dir / "scripts").mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text("skill", encoding="utf-8")
    big = bytes(index % 251 for index in range(SKILL_DIR_HASH_READ_CHUNK_BYTES * 2 + 5))
    (skill_dir / "scripts" / "blob.bin").write_bytes(big)
    return skill_dir


def test_streamed_hash_matches_whole_read_across_chunk_boundaries(tmp_path) -> None:
    skill_dir = _make_skill(tmp_path)

    assert compute_dir_hash(skill_dir) == _whole_read_hash(skill_dir)


def test_missing_or_empty_directory_hashes_to_empty_string(tmp_path) -> None:
    assert compute_dir_hash(tmp_path / "missing") == ""
    assert cached_dir_hash(tmp_path / "missing") == ""


def test_cached_hash_skips_reads_until_stat_fingerprint_moves(tmp_path, monkeypatch) -> None:
    clear_dir_hash_cache()
    skill_dir = _make_skill(tmp_path)
    first = cached_dir_hash(skill_dir)
    reads: list[int] = []
    original = dir_hash._hash_entries
    monkeypatch.setattr(dir_hash, "_hash_entries", lambda entries: reads.append(1) or original(entries))

    assert cached_dir_hash(skill_dir) == first
    assert reads == []

    (skill_dir / "extra.md").write_text("x", encoding="utf-8")
    changed = cached_dir_hash(skill_dir)
    assert changed != first
    assert changed == _whole_read_hash(skill_dir)
    assert reads == [1]


def test_compute_dir_hash_always_reads_and_refreshes_cache(tmp_path) -> None:
    clear_dir_hash_cache()
    skill_dir = _make_skill(tmp_path)
    stale = cached_dir_hash(skill_dir)
    manifest = skill_dir / "SKILL.md"
    stat = manifest.stat()
    manifest.write_text("SKILL", encoding="utf-8")
    os.utime(manifest, ns=(stat.st_atime_ns, stat.st_mtime_ns))

    assert cached_dir_hash(skill_dir) == stale
    fresh = compute_dir_hash(skill_dir)
    assert fresh != stale
    assert cached_dir_hash(skill_dir) == fresh


def test_cache_is_bounded(tmp_path, monkeypatch) -> None:
    clear_dir_hash_cache()
    monkeypatch.setattr(dir_hash, "SKILL_DIR_HASH_CACHE_MAX_ENTRIES", 2)
    for index in range(3):
        skill_dir = tmp_path / f"FAKE-{index}"
        skill_dir.mkdir()
        (skill_dir / "SKILL.md").write_text(str(index), encoding="utf-8")
        cached_dir_hash(skill_dir)

    assert len(dir_hash._CACHE) == 2
    assert str(tmp_path / "FAKE-0") not in dir_hash._CACHE
