"""构建期准备 macOS 12 兼容版 pypdfium2（python/pdfium_compat_build.py，保护清单 §40）。

用合成的 wheel 跑，不联网、不依赖 PyInstaller。
"""

from __future__ import annotations

import hashlib
import os
import subprocess
import zipfile
from pathlib import Path

import pytest

import pdfium_compat_build as build
from app.tools import pdfium_compat

VERSION = pdfium_compat.COMPAT_PYPDFIUM2_VERSION
DIST_INFO = f"pypdfium2-{VERSION}.dist-info"


def _make_wheel(directory: Path, arch: str = "arm64", extra: dict[str, bytes] | None = None, drop=()) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    wheel = directory / build.wheel_filename(arch)
    members = {
        "pypdfium2/__init__.py": b"LABEL = 'compat'\n",
        "pypdfium2/version.json": b'{"major": 5, "minor": 11, "patch": 0}',
        "pypdfium2/__pycache__/__init__.cpython-312.pyc": b"junk",
        "pypdfium2_raw/__init__.py": b"",
        "pypdfium2_raw/libpdfium.dylib": b"\xcf\xfa\xed\xfe fake",
        "pypdfium2_cfg/__init__.py": b"",
        "pypdfium2_cli/__init__.py": b"",
        f"{DIST_INFO}/METADATA": f"Name: pypdfium2\nVersion: {VERSION}\n".encode(),
        **(extra or {}),
    }
    with zipfile.ZipFile(wheel, "w") as zf:
        for name, data in members.items():
            if name not in drop:
                zf.writestr(name, data)
    return wheel


@pytest.fixture
def offline_wheel(tmp_path, monkeypatch):
    """经 STABLEDGE_PDFIUM_COMPAT_WHEEL 提供合成 wheel，并把哈希钉到它上面。"""
    wheel = _make_wheel(tmp_path / "wheels")
    digest = hashlib.sha256(wheel.read_bytes()).hexdigest()
    monkeypatch.setitem(build.WHEEL_SHA256, "arm64", digest)
    monkeypatch.setenv(build.WHEEL_ENV, str(wheel.parent))
    return wheel


def test_wheel_arch_accepts_both_naming_schemes():
    assert build.wheel_arch("aarch64") == build.wheel_arch("arm64") == "arm64"
    assert build.wheel_arch("x86_64") == build.wheel_arch("x64") == "x86_64"
    with pytest.raises(build.CompatBuildError):
        build.wheel_arch("ppc")
    assert build.wheel_filename("x86_64") == f"pypdfium2-{VERSION}-py3-none-macosx_12_0_x86_64.whl"


def test_pinned_hashes_cover_both_mac_archs():
    assert set(build.WHEEL_SHA256) == {"arm64", "x86_64"}
    assert all(len(h) == 64 for h in build.WHEEL_SHA256.values())


def test_fetch_wheel_from_offline_override(offline_wheel, tmp_path):
    assert build.fetch_wheel("aarch64", tmp_path / "dl") == offline_wheel


def test_fetch_wheel_rejects_hash_mismatch(offline_wheel, tmp_path, monkeypatch):
    monkeypatch.setitem(build.WHEEL_SHA256, "arm64", "0" * 64)
    with pytest.raises(build.CompatBuildError, match="sha256"):
        build.fetch_wheel("aarch64", tmp_path / "dl")


def test_fetch_wheel_override_without_file(tmp_path, monkeypatch):
    monkeypatch.setenv(build.WHEEL_ENV, str(tmp_path))
    with pytest.raises(build.CompatBuildError, match="没有"):
        build.fetch_wheel("aarch64", tmp_path / "dl")


def test_fetch_wheel_download_failure_explains_offline_option(tmp_path, monkeypatch):
    monkeypatch.delenv(build.WHEEL_ENV, raising=False)
    seen = {}

    def fake_run(cmd, **_kwargs):
        seen["cmd"] = cmd
        return subprocess.CompletedProcess(cmd, 1, "", "ERROR: network unreachable")

    monkeypatch.setattr(build.subprocess, "run", fake_run)
    with pytest.raises(build.CompatBuildError) as info:
        build.fetch_wheel("x86_64", tmp_path / "dl", pip_python="py")
    assert build.WHEEL_ENV in str(info.value) and "network unreachable" in str(info.value)
    cmd = seen["cmd"]
    assert cmd[:4] == ["py", "-m", "pip", "download"]
    assert f"pypdfium2=={VERSION}" in cmd and "--no-deps" in cmd
    assert cmd[cmd.index("--platform") + 1] == "macosx_12_0_x86_64"
    assert cmd[cmd.index("--only-binary") + 1] == ":all:"


def test_extract_wheel_keeps_only_packages_and_dist_info(tmp_path):
    tree = build.extract_wheel(_make_wheel(tmp_path / "w"), tmp_path / "tree")
    assert sorted(p.name for p in tree.iterdir()) == sorted([*pdfium_compat.COMPAT_TOP_LEVEL, DIST_INFO])
    assert not (tree / "pypdfium2" / "__pycache__").exists()


@pytest.mark.parametrize("bad", ["evil/x.py", "pypdfium2/../../x.py", "pypdfium2-5.11.0.data/scripts/x"])
def test_extract_wheel_rejects_unexpected_entries(tmp_path, bad):
    with pytest.raises(build.CompatBuildError, match="意外条目"):
        build.extract_wheel(_make_wheel(tmp_path / "w", extra={bad: b""}), tmp_path / "tree")


def test_extract_wheel_requires_dylib(tmp_path):
    wheel = _make_wheel(tmp_path / "w", drop=("pypdfium2_raw/libpdfium.dylib",))
    with pytest.raises(build.CompatBuildError, match="结构"):
        build.extract_wheel(wheel, tmp_path / "tree")


def test_stage_for_pyinstaller_splits_binary_from_data(offline_wheel, tmp_path):
    args = build.stage_for_pyinstaller(tmp_path / "stage", "aarch64")
    root = "/".join(pdfium_compat.FROZEN_COMPAT_SUBDIR)
    pairs = list(zip(args[::2], args[1::2], strict=True))
    data = {dest: Path(src) for flag, spec in pairs if flag == "--add-data" for src, dest in [spec.split(os.pathsep)]}
    binaries = [spec.split(os.pathsep) for flag, spec in pairs if flag == "--add-binary"]

    assert set(data) == {f"{root}/{name}" for name in (*pdfium_compat.COMPAT_TOP_LEVEL, DIST_INFO)}
    assert not (data[f"{root}/pypdfium2_raw"] / "libpdfium.dylib").exists()  # 不重复当数据收
    assert len(binaries) == 1
    src, dest = binaries[0]
    assert Path(src).name == "libpdfium.dylib" and Path(src).is_file()
    assert dest == f"{root}/pypdfium2_raw"


def _fake_python_dir(tmp_path: Path) -> Path:
    python_dir = tmp_path / "python"
    (python_dir / "lib" / "python3.12" / "site-packages").mkdir(parents=True)
    (python_dir / "bin").mkdir()
    return python_dir


def test_provision_bundled_python_is_idempotent(offline_wheel, tmp_path, monkeypatch):
    monkeypatch.setattr(build, "lipo_archs", lambda _p: None)
    monkeypatch.setattr(build, "_bytecode_compiler", lambda *_a: None)
    python_dir = _fake_python_dir(tmp_path)
    lib = python_dir / "lib" / "python3.12"
    site_packages = lib / "site-packages"

    target = build.provision_bundled_python(python_dir, "aarch64")
    assert target == lib.joinpath(*pdfium_compat.BUNDLED_COMPAT_SUBDIR).resolve()
    (target / "stale.txt").write_text("old", encoding="utf-8")
    target = build.provision_bundled_python(python_dir, "aarch64")

    assert not (target / "stale.txt").exists()
    assert (target / "pypdfium2_raw" / "libpdfium.dylib").is_file()
    assert (target / DIST_INFO).is_dir()
    module = site_packages / f"{pdfium_compat.BUNDLED_MODULE_NAME}.py"
    assert module.read_bytes() == Path(pdfium_compat.__file__).read_bytes()
    pth = (site_packages / pdfium_compat.BUNDLED_PTH_NAME).read_text(encoding="utf-8")
    assert pth == pdfium_compat.BUNDLED_PTH_LINE + "\n"


def test_provision_rejects_interpreter_of_other_arch(offline_wheel, tmp_path, monkeypatch):
    monkeypatch.setattr(build, "lipo_archs", lambda _p: ["x86_64"])
    with pytest.raises(build.CompatBuildError, match="不符"):
        build.provision_bundled_python(_fake_python_dir(tmp_path), "aarch64")


def test_provision_requires_standalone_layout(tmp_path):
    with pytest.raises(build.CompatBuildError, match="python-build-standalone"):
        build.provision_bundled_python(tmp_path, "aarch64")
