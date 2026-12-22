"""macOS 12 上改用 pypdfium2 兼容版（保护清单 §40）。

pypdfium2 从 5.12.0 起 macOS wheel（arm64 / x86_64）里的 ``libpdfium.dylib`` 最低要求 macOS 13，
而两个 mac 安装包最低支持 macOS 12（§38）。做法是**双版本**：

- 主版本（``requirements-build.txt`` 锁的那个，当前 5.14.0）照常安装 / 打包，macOS 13+ 与 Windows
  行为完全不变；
- 另带一份 :data:`COMPAT_PYPDFIUM2_VERSION`（最后一个 macOS 12 可加载的版本）放在独立目录里，
  只有 Darwin 主版本 < 22（即 macOS < 13）时才由 :class:`CompatFinder` 接管 ``pypdfium2*`` 的导入。

为什么用 ``sys.meta_path`` 而不是改 ``sys.path``：PyInstaller 6 的冻结导入器挂在 ``sys.path_hooks``
上（由 ``PathFinder`` 调用），排在 ``sys.meta_path[0]`` 的 finder 一定先于它被问到，所以在 sidecar 里
也能越过 PYZ 里的 5.14.0；而且只接管 :data:`COMPAT_TOP_LEVEL` 这几个顶层名，不会遮住别的包。
子模块的 ``path`` 落在兼容目录里时同样由本 finder 用 ``FileFinder`` 直接解析，不依赖任何 path hook。

同一份文件两处使用（因此**只能依赖标准库、不能 import app.\\***）：

1. sidecar（PyInstaller onefile）：``app.tools.pdf_backend`` 首次 import pypdfium2 前调
   :func:`activate_for_frozen`，兼容目录是 ``sys._MEIPASS/`` + :data:`FROZEN_COMPAT_SUBDIR`
   （``python/build.py`` 按同一常量放置）。
2. 随包 CPython：``python/pdfium_compat_build.py provision-bundled-python`` 把本文件原样复制成
   ``site-packages/_stabledge_compat.py``，再写 ``stabledge_compat.pth`` 在解释器启动时调
   :func:`activate_for_bundled_python`；兼容目录是 ``lib/python3.x/`` + :data:`BUNDLED_COMPAT_SUBDIR`。
   ``scripts/check-bundle.mjs`` 会比对复制品与本文件是否逐字节一致。

升级主版本（5.14 → 更高）时不用动这里；只有要换兼容版本时才改 :data:`COMPAT_PYPDFIUM2_VERSION`
（连同 ``pdfium_compat_build.py`` 里的 wheel 哈希），且新版本的 dylib ``minos`` 必须 ≤ 12.0。

模块顶层只 import ``os`` / ``sys``：``.pth`` 让它在随包解释器**每次启动**时被导入，macOS 13+ 上
读一次 ``uname`` 就返回。
"""

from __future__ import annotations

import os
import sys

#: macOS 12 兼容版。5.12.0 起 macOS wheel 的 libpdfium.dylib 要求 macOS 13（LC_BUILD_VERSION minos 13.0）。
COMPAT_PYPDFIUM2_VERSION = "5.11.0"
#: 兼容版 wheel 的全部顶层包（top_level.txt）；兼容模式下这些名字一律从兼容目录加载，不与主版本混用。
COMPAT_TOP_LEVEL = frozenset({"pypdfium2", "pypdfium2_raw", "pypdfium2_cfg", "pypdfium2_cli"})
#: 兼容目录里必须有的包；缺任何一个就不启用（宁可走主版本，也不混用两版的 Python 层与 dylib）。
COMPAT_REQUIRED = ("pypdfium2", "pypdfium2_raw")
#: Darwin 22 = macOS 13。低于它才需要兼容版。用内核版本而不是 ``platform.mac_ver()``：后者在
#: 旧 SDK 编译的解释器上可能返回兼容值 10.16，且 ``platform`` 会拖进 plistlib 等一串模块。
FIRST_DARWIN_WITHOUT_COMPAT = 22
#: 仅测试用：设为 ``1`` 时在任何 macOS 版本上都走兼容分支（仍只限 darwin、仍要求兼容目录存在）。默认不设。
FORCE_ENV = "STABLEDGE_FORCE_MACOS12_COMPAT"
#: sidecar：相对 ``sys._MEIPASS``。
FROZEN_COMPAT_SUBDIR = ("stabledge_compat", "macos12")
#: 随包 CPython：相对 ``lib/python3.x``（即 site-packages 的上一级）。
BUNDLED_COMPAT_SUBDIR = ("stabledge-compat", "macos12")
#: 随包 CPython 里本文件的模块名与 .pth 文件名（provision 脚本与 check-bundle 用同一组名字）。
BUNDLED_MODULE_NAME = "_stabledge_compat"
BUNDLED_PTH_NAME = "stabledge_compat.pth"
BUNDLED_PTH_LINE = f"import {BUNDLED_MODULE_NAME}; {BUNDLED_MODULE_NAME}.activate_for_bundled_python()"

_FINDER_MARK = "_stabledge_pdfium_compat"


def darwin_major(release: str | None = None) -> int | None:
    """Darwin 内核主版本（``os.uname().release`` 的第一段）；读不到返回 None。"""
    if release is None:
        try:
            release = os.uname().release
        except (AttributeError, OSError):
            return None
    head = release.split(".", 1)[0]
    return int(head) if head.isdigit() else None


def _mac_ver_major() -> int | None:
    """``platform.mac_ver()`` 的主版本，仅在内核版本读不到时兜底。10.16 是兼容值，视为读不到。"""
    import platform

    head = platform.mac_ver()[0].split(".", 1)[0]
    if not head.isdigit() or int(head) == 10:
        return None
    return int(head)


def needs_compat(
    *,
    platform: str | None = None,
    release: str | None = None,
    env: dict[str, str] | None = None,
) -> bool:
    """当前进程是否该用兼容版：仅 darwin，且 macOS < 13（或测试开关强制）。

    版本完全读不到时返回 False，保证 macOS 13+ 行为不变。
    """
    if (sys.platform if platform is None else platform) != "darwin":
        return False
    if (os.environ if env is None else env).get(FORCE_ENV) == "1":
        return True
    major = darwin_major(release)
    if major is not None:
        return major < FIRST_DARWIN_WITHOUT_COMPAT
    if release is not None:
        return False
    mac_major = _mac_ver_major()
    return mac_major is not None and mac_major < 13


def frozen_compat_dir() -> str | None:
    """sidecar 的兼容目录；非 PyInstaller 环境返回 None。"""
    base = getattr(sys, "_MEIPASS", None)
    return os.path.join(base, *FROZEN_COMPAT_SUBDIR) if base else None


def bundled_compat_dir(module_file: str | None = None) -> str:
    """随包 CPython 的兼容目录：本文件所在 site-packages 的上一级 + :data:`BUNDLED_COMPAT_SUBDIR`。"""
    site_packages = os.path.dirname(os.path.abspath(module_file or __file__))
    return os.path.join(os.path.dirname(site_packages), *BUNDLED_COMPAT_SUBDIR)


def compat_dir_usable(compat_dir: str | None) -> bool:
    return bool(compat_dir) and all(
        os.path.isfile(os.path.join(compat_dir, name, "__init__.py")) for name in COMPAT_REQUIRED
    )


def _is_within(path: str, root: str) -> bool:
    try:
        return os.path.commonpath([os.path.abspath(path), root]) == root
    except ValueError:
        return False


class CompatFinder:
    """``sys.meta_path`` finder：只把 :data:`COMPAT_TOP_LEVEL` 及其子模块解析到兼容目录。"""

    def __init__(self, compat_dir: str) -> None:
        self.compat_dir = os.path.abspath(compat_dir)
        self._finders: dict[str, object] = {}
        setattr(self, _FINDER_MARK, True)

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self.compat_dir!r})"

    def _file_finder(self, directory: str):
        finder = self._finders.get(directory)
        if finder is None:
            from importlib import machinery

            finder = machinery.FileFinder(
                directory,
                (machinery.ExtensionFileLoader, machinery.EXTENSION_SUFFIXES),
                (machinery.SourceFileLoader, machinery.SOURCE_SUFFIXES),
                (machinery.SourcelessFileLoader, machinery.BYTECODE_SUFFIXES),
            )
            self._finders[directory] = finder
        return finder

    def find_spec(self, fullname, path=None, target=None):
        if fullname.partition(".")[0] not in COMPAT_TOP_LEVEL:
            return None
        if "." not in fullname:
            search = [self.compat_dir]
        else:
            # 父包若是从兼容目录加载的，它的 __path__ 就在兼容目录里；否则（理论上不会发生）不插手。
            search = [p for p in (path or ()) if isinstance(p, str) and _is_within(p, self.compat_dir)]
        for directory in search:
            spec = self._file_finder(directory).find_spec(fullname, target)
            if spec is not None:
                return spec
        return None

    def invalidate_caches(self) -> None:
        for finder in self._finders.values():
            finder.invalidate_caches()

    def find_distributions(self, context=None):
        """让 ``importlib.metadata.version("pypdfium2")`` 与实际加载的兼容版一致。"""
        from importlib.metadata import DistributionFinder, MetadataPathFinder

        name = getattr(context, "name", None)
        if not name or name.lower().replace("-", "_").replace(".", "_") != "pypdfium2":
            return iter(())
        return MetadataPathFinder.find_distributions(DistributionFinder.Context(name=name, path=[self.compat_dir]))


def installed_finder() -> CompatFinder | None:
    return next((f for f in sys.meta_path if getattr(f, _FINDER_MARK, False)), None)


def install(compat_dir: str | None) -> bool:
    """把 :class:`CompatFinder` 插到 ``sys.meta_path`` 最前。幂等。

    兼容目录不完整、或主版本已经被 import 过（再接管会让两版混用）时不安装，返回 False。
    """
    if installed_finder() is not None:
        return True
    if not compat_dir_usable(compat_dir):
        return False
    if any(name in sys.modules for name in COMPAT_TOP_LEVEL):
        return False
    sys.meta_path.insert(0, CompatFinder(compat_dir))
    return True


def activate_for_frozen() -> str | None:
    """sidecar 入口：需要且可用时启用兼容版，返回兼容目录；否则返回 None（照常用主版本）。"""
    if not needs_compat():
        return None
    compat_dir = frozen_compat_dir()
    return compat_dir if install(compat_dir) else None


def activate_for_bundled_python() -> None:
    """随包 CPython 的 ``.pth`` 入口。任何异常都吞掉：绝不能让解释器启动因此失败。"""
    try:
        if needs_compat():
            install(bundled_compat_dir())
    except Exception:  # noqa: BLE001 — .pth 里抛异常会在每次启动时打印 traceback
        pass
