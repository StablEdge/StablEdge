"""macOS 12 兼容版 pypdfium2 的选择逻辑（app/tools/pdfium_compat.py，保护清单 §40）。

用假的 ``pypdfium2`` / ``pypdfium2_raw`` 包验证导入去向，不依赖真实 pdfium，任何平台都能跑。
"""

from __future__ import annotations

import importlib
import importlib.machinery
import importlib.metadata
import os
import sys
from pathlib import Path

import pytest

from app.tools import pdf_backend, pdfium_compat
from app.tools.pdfium_compat import (
    BUNDLED_COMPAT_SUBDIR,
    COMPAT_TOP_LEVEL,
    FORCE_ENV,
    FROZEN_COMPAT_SUBDIR,
    CompatFinder,
    darwin_major,
    needs_compat,
)


def _write_fake_dist(root: Path, label: str, version: str) -> None:
    for name in sorted(COMPAT_TOP_LEVEL):
        pkg = root / name
        pkg.mkdir(parents=True)
        (pkg / "__init__.py").write_text(f"LABEL = {label!r}\n", encoding="utf-8")
    (root / "pypdfium2" / "sub.py").write_text(f"LABEL = {label!r}\n", encoding="utf-8")
    dist = root / f"pypdfium2-{version}.dist-info"
    dist.mkdir()
    (dist / "METADATA").write_text(f"Metadata-Version: 2.1\nName: pypdfium2\nVersion: {version}\n", encoding="utf-8")


@pytest.fixture
def import_sandbox(tmp_path, monkeypatch):
    """隔离 sys.path / sys.meta_path / sys.path_hooks / sys.modules，并备好 main / compat 两份假包。"""
    main_dir = tmp_path / "site-packages"
    compat_dir = tmp_path / "compat"
    _write_fake_dist(main_dir, "main", "5.14.0")
    _write_fake_dist(compat_dir, "compat", pdfium_compat.COMPAT_PYPDFIUM2_VERSION)

    saved_modules = {k: v for k, v in sys.modules.items() if k.partition(".")[0] in COMPAT_TOP_LEVEL}
    for name in saved_modules:
        del sys.modules[name]
    monkeypatch.setattr(sys, "path", [str(main_dir), *sys.path])
    monkeypatch.setattr(sys, "meta_path", list(sys.meta_path))
    monkeypatch.setattr(sys, "path_hooks", list(sys.path_hooks))
    monkeypatch.setattr(sys, "path_importer_cache", {})
    importlib.invalidate_caches()
    yield main_dir, compat_dir
    for name in [k for k in sys.modules if k.partition(".")[0] in COMPAT_TOP_LEVEL]:
        del sys.modules[name]
    sys.modules.update(saved_modules)
    importlib.invalidate_caches()


# ---------------------------------------------------------------------------
# 版本判断
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("release", "expected"),
    [("21.6.0", 21), ("22.1.0", 22), ("25.2.0", 25), ("", None), ("x.1", None)],
)
def test_darwin_major_parses_kernel_release(release, expected):
    assert darwin_major(release) == expected


@pytest.mark.parametrize(
    ("release", "expected"),
    [
        ("21.6.0", True),  # macOS 12 Monterey
        ("20.6.0", True),  # macOS 11（不在支持范围，但同样是 < 13）
        ("22.0.0", False),  # macOS 13 Ventura
        ("24.6.0", False),  # macOS 15
        ("25.2.0", False),  # macOS 26
        ("garbage", False),  # 读不懂 → 不动 13+ 行为
    ],
)
def test_needs_compat_only_below_darwin_22(release, expected):
    assert needs_compat(platform="darwin", release=release, env={}) is expected


@pytest.mark.parametrize("plat", ["win32", "linux"])
def test_needs_compat_never_outside_darwin_even_when_forced(plat):
    assert needs_compat(platform=plat, release="21.6.0", env={FORCE_ENV: "1"}) is False


def test_force_switch_is_off_by_default_and_only_exact_one_enables():
    assert needs_compat(platform="darwin", release="25.2.0", env={FORCE_ENV: "1"}) is True
    for value in ("", "0", "true", "yes"):
        assert needs_compat(platform="darwin", release="25.2.0", env={FORCE_ENV: value}) is False
    assert FORCE_ENV not in os.environ or os.environ[FORCE_ENV] != "1"


def test_falls_back_to_mac_ver_when_uname_unavailable(monkeypatch):
    def broken_uname():
        raise OSError("no uname")

    monkeypatch.setattr(os, "uname", broken_uname)
    import platform as platform_mod

    for mac_ver, expected in (("12.7.4", True), ("13.0", False), ("10.16", False), ("", False)):
        monkeypatch.setattr(platform_mod, "mac_ver", lambda v=mac_ver: (v, ("", "", ""), ""))
        assert needs_compat(platform="darwin", env={}) is expected, mac_ver


# ---------------------------------------------------------------------------
# finder 与安装
# ---------------------------------------------------------------------------


def test_without_compat_imports_main_version(import_sandbox):
    import pypdfium2

    assert pypdfium2.LABEL == "main"


def test_install_routes_all_top_levels_and_submodules_to_compat(import_sandbox):
    _, compat_dir = import_sandbox
    assert pdfium_compat.install(str(compat_dir)) is True
    assert isinstance(sys.meta_path[0], CompatFinder)

    import pypdfium2
    import pypdfium2.sub
    import pypdfium2_cfg
    import pypdfium2_cli
    import pypdfium2_raw

    for mod in (pypdfium2, pypdfium2.sub, pypdfium2_raw, pypdfium2_cfg, pypdfium2_cli):
        assert mod.LABEL == "compat", mod
        assert Path(mod.__file__).is_relative_to(compat_dir)
    assert importlib.metadata.version("pypdfium2") == pdfium_compat.COMPAT_PYPDFIUM2_VERSION


def test_install_is_idempotent(import_sandbox):
    _, compat_dir = import_sandbox
    assert pdfium_compat.install(str(compat_dir))
    assert pdfium_compat.install(str(compat_dir))
    assert sum(isinstance(f, CompatFinder) for f in sys.meta_path) == 1


def test_finder_ignores_other_names(import_sandbox):
    _, compat_dir = import_sandbox
    finder = CompatFinder(str(compat_dir))
    assert finder.find_spec("json") is None
    assert finder.find_spec("pypdfium3") is None
    # 子模块的父包不在兼容目录（理论上不会发生）时不插手。
    assert finder.find_spec("pypdfium2.sub", [str(import_sandbox[0] / "pypdfium2")]) is None
    assert list(finder.find_distributions(importlib.metadata.DistributionFinder.Context(name="pillow"))) == []


@pytest.mark.parametrize("missing", ["pypdfium2", "pypdfium2_raw"])
def test_incomplete_compat_dir_is_not_installed(import_sandbox, missing):
    _, compat_dir = import_sandbox
    (compat_dir / missing / "__init__.py").unlink()
    assert pdfium_compat.install(str(compat_dir)) is False
    assert pdfium_compat.install(None) is False
    assert pdfium_compat.install(str(compat_dir / "nope")) is False
    import pypdfium2

    assert pypdfium2.LABEL == "main"


def test_not_installed_after_main_version_already_imported(import_sandbox):
    _, compat_dir = import_sandbox
    import pypdfium2_raw  # noqa: F401  主版本已加载：再接管会两版混用

    assert pdfium_compat.install(str(compat_dir)) is False
    assert pdfium_compat.installed_finder() is None


def test_wins_over_path_hook_importer_like_pyinstaller(import_sandbox, tmp_path):
    """模拟 PyInstaller 6 的冻结导入器：它是 sys.path_hooks 上的 path-entry finder，对 _MEIPASS 下任何
    路径（包括兼容子目录）都声称能提供 pypdfium2*（来自 PYZ = 主版本）。meta_path 最前的 finder 必须先赢。"""
    main_dir, compat_dir = import_sandbox
    meipass = tmp_path / "meipass"
    frozen_compat = meipass.joinpath(*FROZEN_COMPAT_SUBDIR)
    frozen_compat.parent.mkdir(parents=True)
    compat_dir.rename(frozen_compat)

    class FakePyzFinder:
        def __init__(self, path):
            if not str(path).startswith(str(meipass)):
                raise ImportError
            self._main = importlib.machinery.FileFinder(
                str(main_dir), (importlib.machinery.SourceFileLoader, importlib.machinery.SOURCE_SUFFIXES)
            )

        def find_spec(self, fullname, target=None):
            return self._main.find_spec(fullname.rpartition(".")[2], target)

        def invalidate_caches(self):
            pass

    sys.path_hooks.insert(0, FakePyzFinder)
    sys.path.remove(str(main_dir))
    sys.path.insert(0, str(meipass))
    sys.path_importer_cache.clear()

    import pypdfium2 as frozen_main

    assert frozen_main.LABEL == "main"  # 冻结导入器确实会给出主版本
    del sys.modules["pypdfium2"]

    assert pdfium_compat.install(str(frozen_compat))
    import pypdfium2
    import pypdfium2.sub

    assert pypdfium2.LABEL == "compat"
    assert pypdfium2.sub.LABEL == "compat"


# ---------------------------------------------------------------------------
# 两个入口
# ---------------------------------------------------------------------------


def test_activate_for_frozen_uses_meipass_layout(import_sandbox, tmp_path, monkeypatch):
    _, compat_dir = import_sandbox
    meipass = tmp_path / "meipass"
    target = meipass.joinpath(*FROZEN_COMPAT_SUBDIR)
    target.parent.mkdir(parents=True)
    compat_dir.rename(target)
    monkeypatch.setattr(sys, "_MEIPASS", str(meipass), raising=False)

    monkeypatch.setattr(pdfium_compat, "needs_compat", lambda: False)
    assert pdfium_compat.activate_for_frozen() is None
    assert pdfium_compat.installed_finder() is None

    monkeypatch.setattr(pdfium_compat, "needs_compat", lambda: True)
    assert pdfium_compat.activate_for_frozen() == str(target)
    import pypdfium2

    assert pypdfium2.LABEL == "compat"


def test_activate_for_frozen_noop_when_not_frozen(import_sandbox, monkeypatch):
    monkeypatch.delattr(sys, "_MEIPASS", raising=False)
    monkeypatch.setattr(pdfium_compat, "needs_compat", lambda: True)
    assert pdfium_compat.frozen_compat_dir() is None
    assert pdfium_compat.activate_for_frozen() is None


def test_bundled_compat_dir_is_sibling_of_site_packages(tmp_path):
    module = tmp_path / "lib" / "python3.12" / "site-packages" / "_stabledge_compat.py"
    assert pdfium_compat.bundled_compat_dir(str(module)) == str(
        tmp_path.joinpath("lib", "python3.12", *BUNDLED_COMPAT_SUBDIR)
    )


def test_activate_for_bundled_python_never_raises(monkeypatch):
    def boom():
        raise RuntimeError("boom")

    monkeypatch.setattr(pdfium_compat, "needs_compat", boom)
    pdfium_compat.activate_for_bundled_python()


def test_pth_line_imports_module_and_activates():
    line = pdfium_compat.BUNDLED_PTH_LINE
    assert line.startswith("import ")  # site 只 exec 以 import 开头的 .pth 行
    assert "\n" not in line
    assert f"{pdfium_compat.BUNDLED_MODULE_NAME}.activate_for_bundled_python()" in line


def test_module_is_stdlib_only_for_bundled_copy():
    """随包 CPython 里是本文件的原样复制，那边没有 app 包也没有三方依赖。"""
    import ast

    tree = ast.parse(Path(pdfium_compat.__file__).read_text(encoding="utf-8"))
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name.partition(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            imported.add(node.module.partition(".")[0])
    assert imported - {"__future__"} <= set(sys.stdlib_module_names), imported


def test_pdf_backend_selects_compat_once_before_import(monkeypatch):
    calls = []
    monkeypatch.setattr(pdf_backend, "_compat_checked", False)
    monkeypatch.setattr(pdfium_compat, "needs_compat", lambda: True)
    monkeypatch.setattr(pdfium_compat, "activate_for_frozen", lambda: calls.append(1) or "/x")
    pdf_backend._select_macos12_compat()
    pdf_backend._select_macos12_compat()
    assert calls == [1]


def test_pdf_backend_skips_compat_off_macos12(monkeypatch):
    monkeypatch.setattr(pdf_backend, "_compat_checked", False)
    monkeypatch.setattr(pdfium_compat, "needs_compat", lambda: False)
    monkeypatch.setattr(pdfium_compat, "activate_for_frozen", lambda: pytest.fail("must not activate"))
    pdf_backend._select_macos12_compat()
