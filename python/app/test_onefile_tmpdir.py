"""宿主为 PyInstaller 解包改过的 ``TMPDIR``，两个入口最先恢复（connector_app/onefile_tmpdir.py）。

名字和取值要和宿主一侧 ``src-tauri/src/sidecar/unpack_tmp.rs`` 对上。
"""

from __future__ import annotations

import os
from types import SimpleNamespace

import pytest

from connector_app.onefile_tmpdir import (
    ENV_TMPDIR,
    ENV_TMPDIR_RESTORE,
    RESTORE_SET_PREFIX,
    RESTORE_UNSET,
    restore_tmpdir,
)

LINUX = "linux"
RUN_DIR = "/home/u/.local/share/StablEdge/unpack-tmp/run-0123456789ab"
ORIGINAL = "/var/tmp/me"


def test_relay_keeps_the_names_the_host_uses() -> None:
    assert (ENV_TMPDIR, ENV_TMPDIR_RESTORE) == ("TMPDIR", "STABLEDGE_TMPDIR_RESTORE")
    assert (RESTORE_UNSET, RESTORE_SET_PREFIX) == ("unset", "set:")


def test_original_value_is_put_back() -> None:
    env = {ENV_TMPDIR: RUN_DIR, ENV_TMPDIR_RESTORE: RESTORE_SET_PREFIX + ORIGINAL, "HOME": "/home/u"}
    assert restore_tmpdir(env, modules={}, platform=LINUX)
    assert env == {ENV_TMPDIR: ORIGINAL, "HOME": "/home/u"}


def test_an_empty_original_value_stays_set_and_empty() -> None:
    env = {ENV_TMPDIR: RUN_DIR, ENV_TMPDIR_RESTORE: RESTORE_SET_PREFIX}
    assert restore_tmpdir(env, modules={}, platform=LINUX)
    assert env == {ENV_TMPDIR: ""}


def test_no_original_value_removes_tmpdir() -> None:
    env = {ENV_TMPDIR: RUN_DIR, ENV_TMPDIR_RESTORE: RESTORE_UNSET}
    assert restore_tmpdir(env, modules={}, platform=LINUX)
    assert env == {}


def test_an_unknown_relay_value_removes_tmpdir_rather_than_leaking_the_override() -> None:
    env = {ENV_TMPDIR: RUN_DIR, ENV_TMPDIR_RESTORE: "garbage"}
    assert restore_tmpdir(env, modules={}, platform=LINUX)
    assert env == {}


def test_without_the_relay_nothing_changes() -> None:
    """dev 直接跑、旧宿主、宿主退回系统临时目录时都没有这个变量：用户自己的 ``TMPDIR`` 原样留着。"""
    env = {ENV_TMPDIR: ORIGINAL}
    assert not restore_tmpdir(env, modules={}, platform=LINUX)
    assert env == {ENV_TMPDIR: ORIGINAL}
    empty: dict[str, str] = {}
    assert not restore_tmpdir(empty, modules={}, platform=LINUX)
    assert empty == {}


def test_other_platforms_are_left_alone() -> None:
    for platform in ("win32", "darwin"):
        env = {ENV_TMPDIR: RUN_DIR, ENV_TMPDIR_RESTORE: RESTORE_UNSET}
        assert not restore_tmpdir(env, modules={}, platform=platform)
        assert env == {ENV_TMPDIR: RUN_DIR, ENV_TMPDIR_RESTORE: RESTORE_UNSET}


def test_a_tempdir_cached_from_the_override_is_forgotten() -> None:
    cached = SimpleNamespace(tempdir=RUN_DIR)
    env = {ENV_TMPDIR: RUN_DIR, ENV_TMPDIR_RESTORE: RESTORE_SET_PREFIX + ORIGINAL}
    assert restore_tmpdir(env, modules={"tempfile": cached}, platform=LINUX)
    assert cached.tempdir is None


def test_a_tempdir_the_program_chose_itself_is_kept() -> None:
    chosen = "/srv/scratch"
    cached = SimpleNamespace(tempdir=chosen)
    env = {ENV_TMPDIR: RUN_DIR, ENV_TMPDIR_RESTORE: RESTORE_UNSET}
    assert restore_tmpdir(env, modules={"tempfile": cached}, platform=LINUX)
    assert cached.tempdir == chosen


def test_defaults_use_the_real_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_TMPDIR, RUN_DIR)
    monkeypatch.setenv(ENV_TMPDIR_RESTORE, RESTORE_SET_PREFIX + ORIGINAL)
    assert restore_tmpdir(platform=LINUX)
    assert os.environ[ENV_TMPDIR] == ORIGINAL
    assert ENV_TMPDIR_RESTORE not in os.environ
