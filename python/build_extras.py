"""sidecar 打包的可选额外组件：由环境变量给出，不设时构建与原来逐项相同。

- ``STABLEDGE_SIDECAR_EXTRA_WHEELS``：wheel 路径，用 ``os.pathsep`` 分隔；``--no-deps`` 装进 build venv。
- ``STABLEDGE_SIDECAR_EXTRA_REQUIREMENTS``：额外组件的依赖清单（锁版本、带 ``--hash``），
  用 ``--require-hashes`` 装。依赖不进公共的 requirements-build.txt。
- ``STABLEDGE_SIDECAR_COLLECT``：包名，逗号分隔；每个转成 PyInstaller ``--collect-all``（只给 sidecar）。
  运行期才 import 的包静态分析看不到，必须显式收进去。``--collect-all`` 会把包里的 .py 当数据文件一并收进去。
- ``STABLEDGE_SIDECAR_COLLECT_NO_SOURCE``：同上，但不收 .py 源码（P-044：MH 源码不进安装包）。每个包转成
  ``--collect-submodules`` + ``--collect-data`` + ``--collect-binaries`` + ``--copy-metadata``，也就是
  ``--collect-all`` 去掉源码：子模块照样编成字节码进 PYZ，数据文件、动态库和 dist-info 照收。
- ``STABLEDGE_SIDECAR_BASE_CONSTRAINTS``：pip 约束文件（``包==版本``）。基础清单只写下限，每次新建 venv
  都可能解出更新的版本；额外依赖是对着某一份快照锁的，所以先按这份快照把基础依赖钉住再装。

build venv 里另记一份 stamp（额外输入加上基础依赖清单的 sha256：基础清单一改，共用包可能被覆盖成
未验证的版本，也要重装）。这次的输入和 stamp 不一致、或没设变量却留着 stamp 时，
整个 venv 删掉重建，保证不带额外组件的构建一定是干净的。只用标准库：打包前的系统 Python 也要导得进来。

额外依赖不许悄悄改掉 sidecar 已有包的版本：装前装后各列一次，版本变了的包必须在清单里用
``# overrides-sidecar: <包> <旧版本> -> <新版本> (<理由>)`` 写明，否则构建失败。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

ENV_EXTRA_WHEELS = "STABLEDGE_SIDECAR_EXTRA_WHEELS"
ENV_EXTRA_REQUIREMENTS = "STABLEDGE_SIDECAR_EXTRA_REQUIREMENTS"
ENV_COLLECT = "STABLEDGE_SIDECAR_COLLECT"
ENV_COLLECT_NO_SOURCE = "STABLEDGE_SIDECAR_COLLECT_NO_SOURCE"
ENV_BASE_CONSTRAINTS = "STABLEDGE_SIDECAR_BASE_CONSTRAINTS"
WHEEL_SEPARATOR = os.pathsep
COLLECT_SEPARATOR = ","
PACKAGE_NAME_PATTERN = re.compile(r"^[A-Za-z0-9_.]+$")
COLLECT_ALL_FLAG = "--collect-all"
#: ``--collect-all`` 去掉 .py：collect-data 默认不收 .py/.pyc，依赖 dist-info 的 import 也照常。
COLLECT_NO_SOURCE_FLAGS = ("--collect-submodules", "--collect-data", "--collect-binaries", "--copy-metadata")
#: 额外组件 stamp 的文件名（和 requirements 的 stamp 分开）。
EXTRAS_STAMP_NAME = ".extras-hash"
#: 装到一半就失败时留下的标记：下次一定判为不一致、重建。
PENDING_STAMP = "pending"
_HASH_CHUNK = 1 << 20
_OVERRIDE_LINE = re.compile(r"^#\s*overrides-sidecar:\s*(\S+)\s+(\S+)\s*->\s*(\S+)")


@dataclass(frozen=True)
class Extras:
    wheels: tuple[Path, ...] = ()
    requirements: Path | None = None
    collect: tuple[str, ...] = ()
    constraints: Path | None = None
    collect_no_source: tuple[str, ...] = ()


def _split(raw: str | None, separator: str) -> list[str]:
    return [item.strip() for item in (raw or "").split(separator) if item.strip()]


def from_env(env: Mapping[str, str]) -> Extras:
    """解析环境变量；路径不存在、包名不合法直接报错退出，不静默跳过。"""
    wheels = tuple(Path(item) for item in _split(env.get(ENV_EXTRA_WHEELS), WHEEL_SEPARATOR))
    for wheel in wheels:
        if not wheel.is_file():
            raise SystemExit(f"{ENV_EXTRA_WHEELS}: wheel not found: {wheel}")
    requirements = _optional_file(env, ENV_EXTRA_REQUIREMENTS)
    constraints = _optional_file(env, ENV_BASE_CONSTRAINTS)
    collect = _package_names(env, ENV_COLLECT)
    collect_no_source = _package_names(env, ENV_COLLECT_NO_SOURCE)
    return Extras(
        wheels=wheels,
        requirements=requirements,
        collect=collect,
        constraints=constraints,
        collect_no_source=collect_no_source,
    )


def _package_names(env: Mapping[str, str], key: str) -> tuple[str, ...]:
    names = tuple(_split(env.get(key), COLLECT_SEPARATOR))
    for name in names:
        if not PACKAGE_NAME_PATTERN.fullmatch(name):
            raise SystemExit(f"{key}: invalid package name: {name!r}")
    return names


def _optional_file(env: Mapping[str, str], key: str) -> Path | None:
    raw = (env.get(key) or "").strip()
    if not raw:
        return None
    path = Path(raw)
    if not path.is_file():
        raise SystemExit(f"{key}: file not found: {path}")
    return path


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(_HASH_CHUNK), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fingerprint(extras: Extras, base_requirements: Path) -> str | None:
    """会改 venv 的输入（wheel、依赖清单、基础约束）连同基础清单的指纹；没有额外输入时为 None。

    ``collect`` 不改 venv，不算。
    """
    if not extras.wheels and extras.requirements is None and extras.constraints is None:
        return None
    material = {
        "base": _sha256(base_requirements),
        "wheels": [[wheel.name, _sha256(wheel)] for wheel in extras.wheels],
        "requirements": _sha256(extras.requirements) if extras.requirements else None,
        "constraints": _sha256(extras.constraints) if extras.constraints else None,
    }
    return hashlib.sha256(json.dumps(material, sort_keys=True).encode("utf-8")).hexdigest()


def has_requirements(path: Path) -> bool:
    """清单里去掉注释和空行后还有内容；空清单交给 ``pip install -r`` 会报错。"""
    lines = path.read_text(encoding="utf-8").splitlines()
    return any(line.split("#", 1)[0].strip() for line in lines)


def install_commands(extras: Extras, pip_exe: Path) -> list[list[str]]:
    """先装依赖（逐个校验 hash），再装 wheel 本体（不带依赖、覆盖旧版本）。"""
    commands: list[list[str]] = []
    if extras.requirements is not None and has_requirements(extras.requirements):
        commands.append([str(pip_exe), "install", "--no-cache-dir", "--require-hashes", "-r", str(extras.requirements)])
    if extras.wheels:
        commands.append(
            [str(pip_exe), "install", "--no-cache-dir", "--no-deps", "--force-reinstall", *map(str, extras.wheels)]
        )
    return commands


def pin_command(extras: Extras, pip_exe: Path, base_requirements: Path) -> list[str] | None:
    """按约束文件重装基础依赖（把新建 venv 里解出的更新版本拉回快照）；没设约束时为 None。"""
    if extras.constraints is None:
        return None
    return [str(pip_exe), "install", "--no-cache-dir", "-r", str(base_requirements), "-c", str(extras.constraints)]


def collect_args(extras: Extras) -> list[str]:
    args: list[str] = []
    for name in extras.collect:
        args += [COLLECT_ALL_FLAG, name]
    for name in extras.collect_no_source:
        for flag in COLLECT_NO_SOURCE_FLAGS:
            args += [flag, name]
    return args


def _canonical(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def declared_overrides(requirements: Path | None) -> dict[str, tuple[str, str]]:
    """清单里声明的版本覆盖：``{规范包名: (旧版本, 新版本)}``。"""
    if requirements is None:
        return {}
    found: dict[str, tuple[str, str]] = {}
    for line in requirements.read_text(encoding="utf-8").splitlines():
        match = _OVERRIDE_LINE.match(line.strip())
        if match:
            found[_canonical(match.group(1))] = (match.group(2), match.group(3))
    return found


def undeclared_changes(
    before: Mapping[str, str], after: Mapping[str, str], declared: Mapping[str, tuple[str, str]]
) -> list[str]:
    """装额外依赖前后版本变了（或被卸掉）、但没按原样声明的包（``包 旧 -> 新``）。"""
    new = {_canonical(name): version for name, version in after.items()}
    problems = []
    for name, version in sorted(before.items()):
        key = _canonical(name)
        now = new.get(key, "(removed)")
        if now != version and declared.get(key) != (version, now):
            problems.append(f"{key} {version} -> {now}")
    return problems


def stale_overrides(
    before: Mapping[str, str], after: Mapping[str, str], declared: Mapping[str, tuple[str, str]]
) -> list[str]:
    """声明了覆盖、这次却没发生的包（上游升级后的失效声明）；只提示，不让构建失败。"""
    old = {_canonical(name): version for name, version in before.items()}
    new = {_canonical(name): version for name, version in after.items()}
    return sorted(key for key, pair in declared.items() if (old.get(key), new.get(key)) != pair)


def installed_versions(pip_exe: Path) -> dict[str, str]:
    output = subprocess.run(
        [str(pip_exe), "list", "--format=json", "--disable-pip-version-check"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return {item["name"]: item["version"] for item in json.loads(output)}


def _read_stamp(stamp: Path) -> str | None:
    return stamp.read_text(encoding="utf-8").strip() if stamp.exists() else None


def apply(
    extras: Extras,
    venv_dir: Path,
    pip_exe: Path,
    ensure_venv: Callable[[], None],
    base_requirements: Path,
    run: Callable[[Sequence[str]], object] = lambda cmd: subprocess.run(cmd, check=True),
    versions: Callable[[Path], Mapping[str, str]] = installed_versions,
) -> None:
    """让 build venv 与这次的额外输入一致：已一致就不动；venv 里装过别的额外组件就删掉重建再装。"""
    wanted = fingerprint(extras, base_requirements)
    stamp = venv_dir / EXTRAS_STAMP_NAME
    current = _read_stamp(stamp)
    if current == wanted:
        return
    if current is not None:
        print("Build venv has other optional components; recreating …")
        shutil.rmtree(venv_dir)
        ensure_venv()
    if wanted is None:
        return
    stamp.write_text(PENDING_STAMP, encoding="utf-8")
    pin = pin_command(extras, pip_exe, base_requirements)
    if pin is not None:
        print("Pinning build dependencies to the constraints snapshot …")
        run(pin)
    print("Installing optional components …")
    before = versions(pip_exe)
    for command in install_commands(extras, pip_exe):
        run(command)
    after = versions(pip_exe)
    declared = declared_overrides(extras.requirements)
    for name in stale_overrides(before, after, declared):
        print(f"WARNING: '# overrides-sidecar: {name}' did not happen in this build; remove it if stale")
    problems = undeclared_changes(before, after, declared)
    if problems:
        # stamp 留在 pending：下次一定重建。
        raise SystemExit(
            "optional components changed sidecar packages without '# overrides-sidecar:': " + "; ".join(problems)
        )
    stamp.write_text(wanted, encoding="utf-8")
