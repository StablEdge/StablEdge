from __future__ import annotations

import os

import pytest

from app.skills import shared_async, watcher
from app.skills.dir_hash import clear_dir_hash_cache
from app.skills.watcher import _content_signature

_STABLE_FILES = (("a", "user", 1, 1),)


def test_content_signature_covers_non_markdown_skill_files(tmp_path) -> None:
    skill_dir = tmp_path / "user" / "demo"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text(
        "---\nname: demo\ndescription: demo\n---\nbody",
        encoding="utf-8",
    )
    script = skill_dir / "scripts" / "run.py"
    script.parent.mkdir()
    script.write_text("print(1)", encoding="utf-8")

    before = _content_signature(str(tmp_path))
    script.write_text("print(2)", encoding="utf-8")
    after = _content_signature(str(tmp_path))

    assert before
    assert after
    assert before != after


def test_content_signature_changes_when_resource_is_added_or_removed(tmp_path) -> None:
    skill_dir = tmp_path / "user" / "demo"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text("skill", encoding="utf-8")
    before = _content_signature(str(tmp_path))

    resource = skill_dir / "asset.bin"
    resource.write_bytes(b"\x00\x01")
    added = _content_signature(str(tmp_path))
    resource.unlink()
    removed = _content_signature(str(tmp_path))

    assert added != before
    assert removed == before


@pytest.mark.asyncio
async def test_watcher_debounces_then_reloads_before_host_rescan(monkeypatch) -> None:
    signatures = iter(["old", "new", "new"])
    events = []

    async def no_wait(_seconds):
        return None

    async def record_rescan():
        events.append("rescan")
        raise watcher.asyncio.CancelledError

    fingerprints = iter([(), _STABLE_FILES, _STABLE_FILES])
    tops = iter([(), (("top", 1, 1),)])
    monkeypatch.setattr(watcher, "_content_signature", lambda *_args: next(signatures))
    monkeypatch.setattr(watcher, "_stat_fingerprint", lambda *_args: next(fingerprints))
    monkeypatch.setattr(watcher, "_top_fingerprint", lambda *_args: next(tops, (("top", 1, 1),)))
    monkeypatch.setattr(watcher.asyncio, "sleep", no_wait)
    monkeypatch.setattr(watcher, "DEBOUNCE_SECONDS", 0.0)

    async def record_reload() -> int:
        events.append("reload")
        return 1

    monkeypatch.setattr(shared_async, "shared_reload_async", record_reload)
    monkeypatch.setattr(watcher, "_request_host_rescan", record_rescan)

    await watcher._poll_loop("C:/skills")

    assert events == ["reload", "rescan"]


def test_stat_fingerprint_tracks_size_mtime_and_membership(tmp_path) -> None:
    skill_dir = tmp_path / "user" / "demo"
    skill_dir.mkdir(parents=True)
    script = skill_dir / "run.py"
    script.write_text("print(1)", encoding="utf-8")
    before = watcher._stat_fingerprint(str(tmp_path))

    assert watcher._stat_fingerprint(str(tmp_path)) == before
    script.write_text("print(22)", encoding="utf-8")
    edited = watcher._stat_fingerprint(str(tmp_path))
    (skill_dir / "extra.md").write_text("x", encoding="utf-8")
    added = watcher._stat_fingerprint(str(tmp_path))

    assert edited != before
    assert added != edited


@pytest.mark.asyncio
async def test_watcher_skips_content_hash_while_stat_fingerprint_is_stable(monkeypatch) -> None:
    content_calls = []
    polls = iter(range(5))

    async def no_wait(_seconds):
        if next(polls, None) is None:
            raise watcher.asyncio.CancelledError

    def signature(*_args):
        content_calls.append(1)
        return "same"

    monkeypatch.setattr(watcher, "_content_signature", signature)
    monkeypatch.setattr(watcher, "_stat_fingerprint", lambda *_args: _STABLE_FILES)
    monkeypatch.setattr(watcher, "_top_fingerprint", lambda *_args: ())
    monkeypatch.setattr(watcher.asyncio, "sleep", no_wait)

    await watcher._poll_loop("C:/skills")

    assert len(content_calls) == 1


def _record_poll_loop(monkeypatch, *, polls: int) -> tuple[list[tuple], list[int]]:
    """顶层与全树 stat 都稳定，记录每次内容签名的参数和全树扫描次数。"""
    content_calls: list[tuple] = []
    deep_scans: list[int] = []
    remaining = iter(range(polls))

    async def no_wait(_seconds):
        if next(remaining, None) is None:
            raise watcher.asyncio.CancelledError

    def deep(*_args):
        deep_scans.append(1)
        return _STABLE_FILES

    monkeypatch.setattr(watcher, "_content_signature", lambda *args: content_calls.append(args) or "same")
    monkeypatch.setattr(watcher, "_stat_fingerprint", deep)
    monkeypatch.setattr(watcher, "_top_fingerprint", lambda *_args: ())
    monkeypatch.setattr(watcher.asyncio, "sleep", no_wait)
    return content_calls, deep_scans


@pytest.mark.asyncio
async def test_full_content_safety_net_runs_uncached_on_small_trees(monkeypatch) -> None:
    content_calls, _ = _record_poll_loop(monkeypatch, polls=3)
    monkeypatch.setattr(watcher, "FULL_CHECK_INTERVAL_SECONDS", 0.0)

    await watcher._poll_loop("C:/skills")

    assert content_calls[0] == ("C:/skills", True)
    assert content_calls[1:] == [("C:/skills", False)] * 3


@pytest.mark.asyncio
async def test_full_content_safety_net_is_skipped_above_file_threshold(monkeypatch) -> None:
    content_calls, deep_scans = _record_poll_loop(monkeypatch, polls=3)
    monkeypatch.setattr(watcher, "FULL_CHECK_INTERVAL_SECONDS", 0.0)
    monkeypatch.setattr(watcher, "FULL_CHECK_MAX_FILES", 0)
    monkeypatch.setattr(watcher, "DEEP_SCAN_MAX_INTERVAL_SECONDS", 0.0)

    await watcher._poll_loop("C:/skills")

    # 深度扫描照常到期（间隔上限夹到 0），但指纹不变就不重算内容。
    assert len(deep_scans) == 1 + 3
    assert content_calls == [("C:/skills", True)]


def test_deep_scan_interval_spreads_by_file_count_within_bounds() -> None:
    assert watcher._deep_scan_interval(0) == watcher.POLL_INTERVAL_SECONDS
    spread = 50_000 / watcher.STAT_FILES_PER_SECOND
    expected = min(max(spread, watcher.POLL_INTERVAL_SECONDS), watcher.DEEP_SCAN_MAX_INTERVAL_SECONDS)
    assert watcher._deep_scan_interval(50_000) == expected
    assert watcher._deep_scan_interval(10**9) == watcher.DEEP_SCAN_MAX_INTERVAL_SECONDS


def test_top_fingerprint_sees_new_skill_and_skill_md_but_not_deep_files(tmp_path) -> None:
    skill_dir = tmp_path / "user" / "FAKE-1"
    (skill_dir / "nested").mkdir(parents=True)
    deep_file = skill_dir / "nested" / "a.md"
    deep_file.write_text("x", encoding="utf-8")
    before = watcher._top_fingerprint(str(tmp_path))

    stat = deep_file.stat()
    deep_file.write_text("xyz", encoding="utf-8")
    os.utime(deep_file, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    assert watcher._top_fingerprint(str(tmp_path)) == before

    (skill_dir / "SKILL.md").write_text("skill", encoding="utf-8")
    with_skill_md = watcher._top_fingerprint(str(tmp_path))
    assert with_skill_md != before
    (tmp_path / "plugins" / "FAKE-2").mkdir(parents=True)
    assert watcher._top_fingerprint(str(tmp_path)) != with_skill_md


def test_trusted_signature_reuses_cache_until_stat_fingerprint_moves(tmp_path) -> None:
    clear_dir_hash_cache()
    skill_dir = tmp_path / "user" / "FAKE-1"
    skill_dir.mkdir(parents=True)
    script = skill_dir / "run.py"
    script.write_text("print(1)", encoding="utf-8")
    before = _content_signature(str(tmp_path), True)

    stat = script.stat()
    script.write_text("print(2)", encoding="utf-8")
    os.utime(script, ns=(stat.st_atime_ns, stat.st_mtime_ns))

    assert _content_signature(str(tmp_path), True) == before
    uncached = _content_signature(str(tmp_path))
    assert uncached != before
    # 非缓存路径顺带刷新缓存，之后的缓存路径拿到新值。
    assert _content_signature(str(tmp_path), True) == uncached


def test_plugin_enabled_marker_changes_signature(tmp_path) -> None:
    plugin_dir = tmp_path / "plugins" / "FAKE-2"
    plugin_dir.mkdir(parents=True)
    (plugin_dir / "SKILL.md").write_text("skill", encoding="utf-8")
    before = _content_signature(str(tmp_path))

    (tmp_path / "plugins" / ".FAKE-2.enabled").write_text("", encoding="utf-8")

    assert _content_signature(str(tmp_path)) != before
