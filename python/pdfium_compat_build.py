"""构建期：准备 macOS 12 兼容版 pypdfium2（保护清单 §40；运行期逻辑见 app/tools/pdfium_compat.py）。

两个消费方：

- ``build.py``（Darwin）：:func:`stage_for_pyinstaller` 下载并解开兼容版 wheel，返回额外的
  PyInstaller 参数，把它收进 sidecar onefile 的 ``stabledge_compat/macos12/``。dylib 走
  ``--add-binary``（与 hook 收的主版本 dylib 同样处理 / 签名），其余走 ``--add-data``。
- 随包 CPython（``src-tauri/resources/python``，不入库，每台构建机 provision）：

  .. code-block:: sh

      python3 python/pdfium_compat_build.py provision-bundled-python \\
          --python-dir src-tauri/resources/python [--arch aarch64|x86_64]

  装 ``lib/python3.x/stabledge-compat/macos12/``、``site-packages/_stabledge_compat.py``（运行期模块的原样
  复制）与 ``site-packages/stabledge_compat.pth``。可重复执行（每次整目录替换）。

wheel 来源：``pip download``（沿用构建机的 pip 配置 / 镜像），下载后按 :data:`WHEEL_SHA256` 校验。
离线时可设 :data:`WHEEL_ENV` 指向事先下好的 wheel 文件（或所在目录），同样校验哈希。

只用标准库：``build.py`` 用系统 Python 跑、provision 也可能在没有任何三方包的解释器上跑。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

from app.tools.pdfium_compat import (
    BUNDLED_COMPAT_SUBDIR,
    BUNDLED_MODULE_NAME,
    BUNDLED_PTH_LINE,
    BUNDLED_PTH_NAME,
    COMPAT_PYPDFIUM2_VERSION,
    COMPAT_TOP_LEVEL,
    FORCE_ENV,
    FROZEN_COMPAT_SUBDIR,
)

#: 运行期模块源文件；随包 CPython 里的 ``_stabledge_compat.py`` 必须与它逐字节一致（check-bundle 会比对）。
COMPAT_MODULE_SRC = Path(__file__).parent / "app" / "tools" / "pdfium_compat.py"

#: PyPI 上 ``pypdfium2==5.11.0`` 两个 macOS wheel 的 sha256（2026-11 核对 pypi.org JSON API）。
#: 换 :data:`COMPAT_PYPDFIUM2_VERSION` 时必须一起换；主版本（requirements-build.txt）升级与此无关。
WHEEL_SHA256 = {
    "arm64": "73fe55dd258f02332bc0a34128ddc2994fd610e664d1f2f7d78dd9e2570f15ee",
    "x86_64": "badb4f4df98e25fb1b58301911c98fa18da60de98b0223a6ffa91717be068b96",
}
#: 离线构建：指向事先下载好的兼容版 wheel（文件或目录）。
WHEEL_ENV = "STABLEDGE_PDFIUM_COMPAT_WHEEL"
#: 与 scripts/macos-target.mjs 的 ``STABLEDGE_MACOS_TARGET`` 同名同值域。
MACOS_TARGET_ENV = "STABLEDGE_MACOS_TARGET"

#: 各种架构写法 → wheel 平台标签里的架构名。
_WHEEL_ARCH = {"aarch64": "arm64", "arm64": "arm64", "x86_64": "x86_64", "x64": "x86_64"}

_DIST_INFO = f"pypdfium2-{COMPAT_PYPDFIUM2_VERSION}.dist-info"
_DYLIB_REL = ("pypdfium2_raw", "libpdfium.dylib")


class CompatBuildError(RuntimeError):
    """准备兼容版失败；消息里带修复指引。"""


def wheel_arch(arch: str) -> str:
    try:
        return _WHEEL_ARCH[arch]
    except KeyError:
        raise CompatBuildError(f"不认识的架构 {arch!r}：只支持 aarch64 / x86_64") from None


def default_arch() -> str:
    """目标架构：``STABLEDGE_MACOS_TARGET``，不设 = 本机。"""
    return (os.environ.get(MACOS_TARGET_ENV) or "").strip() or platform.machine()


def wheel_filename(arch: str) -> str:
    return f"pypdfium2-{COMPAT_PYPDFIUM2_VERSION}-py3-none-macosx_12_0_{wheel_arch(arch)}.whl"


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fetch_wheel(arch: str, dest_dir: Path, pip_python: str = sys.executable) -> Path:
    """取兼容版 wheel 并校验 sha256；返回 wheel 路径。"""
    name = wheel_filename(arch)
    override = os.environ.get(WHEEL_ENV, "").strip()
    if override:
        wheel = Path(override)
        if wheel.is_dir():
            wheel = wheel / name
        if not wheel.is_file():
            raise CompatBuildError(f"{WHEEL_ENV}={override} 下没有 {name}")
    else:
        dest_dir.mkdir(parents=True, exist_ok=True)
        cmd = [
            pip_python,
            "-m",
            "pip",
            "download",
            f"pypdfium2=={COMPAT_PYPDFIUM2_VERSION}",
            "--only-binary",
            ":all:",
            "--no-deps",
            "--platform",
            f"macosx_12_0_{wheel_arch(arch)}",
            "-d",
            str(dest_dir),
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        wheel = dest_dir / name
        if result.returncode != 0 or not wheel.is_file():
            detail = (result.stderr or result.stdout).strip().splitlines()[-5:]
            raise CompatBuildError(
                f"下载 macOS 12 兼容版 pypdfium2=={COMPAT_PYPDFIUM2_VERSION}（{name}）失败："
                + " | ".join(detail)
                + f"。需要能访问 PyPI（或 pip 配置的镜像）；离线构建可先在联网机器上下载该 wheel，"
                f"再设 {WHEEL_ENV}=<wheel 文件或目录>。"
            )
    actual = _sha256(wheel)
    expected = WHEEL_SHA256[wheel_arch(arch)]
    if actual != expected:
        raise CompatBuildError(f"{wheel} sha256 不符：{actual}，期望 {expected}")
    return wheel


def extract_wheel(wheel: Path, dest: Path) -> Path:
    """只解出兼容版的顶层包与 dist-info（拒绝其它路径与路径穿越）；返回 dest。"""
    allowed = set(COMPAT_TOP_LEVEL) | {_DIST_INFO}
    dest.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(wheel) as zf:
        for member in zf.infolist():
            parts = Path(member.filename).parts
            if not parts or parts[0] not in allowed or ".." in parts or Path(member.filename).is_absolute():
                raise CompatBuildError(f"{wheel.name} 含意外条目：{member.filename}")
            if "__pycache__" in parts:
                continue
            zf.extract(member, dest)
    missing = [name for name in (*COMPAT_TOP_LEVEL, _DIST_INFO) if not (dest / name).is_dir()]
    if missing or not dest.joinpath(*_DYLIB_REL).is_file():
        raise CompatBuildError(f"{wheel.name} 结构不符合预期，缺少：{missing or '/'.join(_DYLIB_REL)}")
    return dest


def stage_for_pyinstaller(staging_root: Path, arch: str, pip_python: str = sys.executable) -> list[str]:
    """下载、解开兼容版并返回要追加给 PyInstaller 的 ``--add-data`` / ``--add-binary`` 参数。

    暂存目录由调用方负责清理，且要活到 PyInstaller 结束。
    """
    wheel = fetch_wheel(arch, staging_root / "wheel", pip_python)
    tree = extract_wheel(wheel, staging_root / "tree")
    binary_dir = staging_root / "binary"
    binary_dir.mkdir(parents=True, exist_ok=True)
    dylib = binary_dir / _DYLIB_REL[-1]
    # dylib 移出数据树：`--add-data` 整目录收编，留在里面就会以数据和二进制各收一份。
    shutil.move(str(tree.joinpath(*_DYLIB_REL)), dylib)

    dest_root = "/".join(FROZEN_COMPAT_SUBDIR)
    args: list[str] = []
    for entry in sorted(tree.iterdir()):
        args += ["--add-data", f"{entry}{os.pathsep}{dest_root}/{entry.name}"]
    args += ["--add-binary", f"{dylib}{os.pathsep}{dest_root}/{_DYLIB_REL[0]}"]
    return args


# ---------------------------------------------------------------------------
# 随包 CPython
# ---------------------------------------------------------------------------


def stdlib_dir(python_dir: Path) -> Path:
    """``<python_dir>/lib/python3.x``（必须唯一且含 site-packages）。"""
    lib = python_dir / "lib"
    found = sorted(p for p in lib.glob("python3.*") if (p / "site-packages").is_dir()) if lib.is_dir() else []
    if len(found) != 1:
        raise CompatBuildError(
            f"{python_dir} 不像 python-build-standalone 布局：lib/python3.*/site-packages 应恰有一个，实际 {found}"
        )
    return found[0]


def _runnable(python: Path) -> bool:
    try:
        return subprocess.run([str(python), "-c", "pass"], capture_output=True, timeout=60).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def _bytecode_compiler(python_dir: Path, lib: Path) -> str | None:
    """能为目标版本编 .pyc 的解释器：优先随包解释器（交叉时跑不起来），否则同版本的当前解释器。"""
    bundled = python_dir / "bin" / "python3"
    if _runnable(bundled):
        return str(bundled)
    if lib.name == f"python{sys.version_info[0]}.{sys.version_info[1]}":
        return sys.executable
    return None


def lipo_archs(binary: Path) -> list[str] | None:
    """``lipo -archs``（跟随软链）；读不到返回 None。"""
    try:
        result = subprocess.run(["lipo", "-archs", str(binary)], capture_output=True, text=True)
    except OSError:
        return None
    return result.stdout.split() if result.returncode == 0 and result.stdout.strip() else None


def provision_bundled_python(python_dir: Path, arch: str, pip_python: str = sys.executable) -> Path:
    """在随包 CPython 里装兼容版与 .pth 钩子；幂等。返回兼容目录。"""
    python_dir = python_dir.resolve()
    lib = stdlib_dir(python_dir)
    interp_archs = lipo_archs(python_dir / "bin" / "python3")
    if interp_archs is not None and wheel_arch(arch) not in interp_archs:
        raise CompatBuildError(
            f"{python_dir}/bin/python3 是 {' '.join(interp_archs)}，与目标架构 {arch} 不符："
            "先 provision 目标架构的 python-build-standalone，或用 --arch 指定正确架构。"
        )
    site_packages = lib / "site-packages"
    target = lib.joinpath(*BUNDLED_COMPAT_SUBDIR)

    with tempfile.TemporaryDirectory(prefix="stabledge-pdfium-compat-") as tmp:
        tree = extract_wheel(fetch_wheel(arch, Path(tmp) / "wheel", pip_python), Path(tmp) / "tree")
        if target.exists():
            shutil.rmtree(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(tree, target)

    module = site_packages / f"{BUNDLED_MODULE_NAME}.py"
    shutil.copyfile(COMPAT_MODULE_SRC, module)
    (site_packages / BUNDLED_PTH_NAME).write_text(BUNDLED_PTH_LINE + "\n", encoding="utf-8")
    for stale in (site_packages / "__pycache__").glob(f"{BUNDLED_MODULE_NAME}.*.pyc"):
        stale.unlink()

    # 预编译 .pyc：装进 .app 后目录不可写，不预编译就每次启动都在内存里重新编译。
    compiler = _bytecode_compiler(python_dir, lib)
    if compiler:
        subprocess.run([compiler, "-m", "compileall", "-q", str(target), str(module)], check=True)
    else:
        print(f"[pdfium-compat] 跳过 .pyc 预编译：没有可用的 {lib.name} 解释器（不影响功能）")
    return target


#: 用随包解释器实测：打印实际加载的版本、文件位置与 metadata 版本，并让 pdfium 真正建一个文档。
_PROBE = """
import importlib.metadata, json, pypdfium2, pypdfium2_raw
doc = pypdfium2.PdfDocument.new()
doc.new_page(200, 200)
pages = len(doc)
doc.close()
print(json.dumps({
    "version": pypdfium2.PYPDFIUM_INFO.version,
    "file": pypdfium2.__file__,
    "raw": pypdfium2_raw.__file__,
    "metadata": importlib.metadata.version("pypdfium2"),
    "pages": pages,
}))
"""


def probe_bundled_python(python: Path, force: bool) -> dict:
    env = {k: v for k, v in os.environ.items() if k != FORCE_ENV}
    if force:
        env[FORCE_ENV] = "1"
    result = subprocess.run(
        [str(python), "-c", _PROBE], capture_output=True, text=True, encoding="utf-8", errors="replace", env=env
    )
    if result.returncode != 0:
        raise CompatBuildError(f"随包 Python 探测失败（force={force}）：{result.stderr.strip()}")
    return json.loads(result.stdout.strip().splitlines()[-1])


def verify_bundled_python(python_dir: Path) -> None:
    """非交叉时实测两条分支：强制兼容 → 兼容版；不强制 → 打印当前（13+ 上应是主版本）。"""
    python_dir = python_dir.resolve()
    python = python_dir / "bin" / "python3"
    if not _runnable(python):
        print("[pdfium-compat] 随包解释器在本机跑不起来（交叉架构？），跳过实测；请在目标架构机器上补跑 verify")
        return
    compat_root = str(stdlib_dir(python_dir).joinpath(*BUNDLED_COMPAT_SUBDIR))
    forced = probe_bundled_python(python, force=True)
    if forced["version"] != COMPAT_PYPDFIUM2_VERSION or not forced["raw"].startswith(compat_root + os.sep):
        raise CompatBuildError(f"强制兼容分支没有加载兼容版：{forced}")
    print(f"[pdfium-compat] {FORCE_ENV}=1 → {json.dumps(forced, ensure_ascii=False)}")
    default = probe_bundled_python(python, force=False)
    print(f"[pdfium-compat] 默认分支 → {json.dumps(default, ensure_ascii=False)}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    sub = parser.add_subparsers(dest="command", required=True)
    prov = sub.add_parser("provision-bundled-python", help="在随包 CPython 里安装兼容版与 .pth 钩子")
    prov.add_argument("--python-dir", type=Path, required=True)
    prov.add_argument("--arch", default=None, help="aarch64 / x86_64；默认 STABLEDGE_MACOS_TARGET 或本机")
    ver = sub.add_parser("verify-bundled-python", help="用随包解释器实测兼容 / 默认两条分支")
    ver.add_argument("--python-dir", type=Path, required=True)
    stage = sub.add_parser("stage-sidecar", help="只做 sidecar 的暂存，打印 PyInstaller 参数（调试 / 最小 demo 用）")
    stage.add_argument("--out", type=Path, required=True)
    stage.add_argument("--arch", default=None)
    args = parser.parse_args(argv)

    try:
        if args.command == "provision-bundled-python":
            target = provision_bundled_python(args.python_dir, args.arch or default_arch())
            print(f"[pdfium-compat] pypdfium2 {COMPAT_PYPDFIUM2_VERSION} → {target}")
            verify_bundled_python(args.python_dir)
        elif args.command == "verify-bundled-python":
            verify_bundled_python(args.python_dir)
        else:
            if args.out.exists():
                shutil.rmtree(args.out)
            extra = stage_for_pyinstaller(args.out, args.arch or default_arch())
            (args.out / "pyinstaller-args.txt").write_text("\n".join(extra) + "\n", encoding="utf-8")
            print("\n".join(extra))
    except CompatBuildError as e:
        print(f"[pdfium-compat] FAIL: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
