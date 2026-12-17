"""`python/build_extras.py` 与 `build.py` 的可选额外组件：不设变量时与原构建逐项相同。"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

import build
import build_extras
from build_extras import (
    ENV_BASE_CONSTRAINTS,
    ENV_COLLECT,
    ENV_COLLECT_NO_SOURCE,
    ENV_EXTRA_REQUIREMENTS,
    ENV_EXTRA_WHEELS,
    Extras,
)


def _command(extras: Extras) -> list[str]:
    return build.sidecar_command("py", "agent-sidecar-x", Path("skills"), extras)


def test_no_variables_keeps_the_sidecar_command_unchanged() -> None:
    extras = build_extras.from_env({})
    assert extras == Extras()
    assert build_extras.fingerprint(extras, build.REQ_FILE) is None
    command = _command(extras)
    assert build_extras.COLLECT_ALL_FLAG not in command
    assert command[-1] == "app/main.py"
    assert command[:3] == ["py", "-m", "PyInstaller"]
    assert command.count("--exclude-module") == len(build.EXCLUDES)


def test_collect_adds_collect_all_before_the_entry_point() -> None:
    extras = build_extras.from_env({ENV_COLLECT: " pkg_a, ,pkg.b "})
    assert extras.collect == ("pkg_a", "pkg.b")
    command = _command(extras)
    assert command[-5:] == ["--collect-all", "pkg_a", "--collect-all", "pkg.b", "app/main.py"]
    assert command[:-5] == _command(Extras())[:-1]


def test_collect_no_source_never_uses_collect_all() -> None:
    """P-044：--collect-all 会把 .py 当数据文件收进 exe；不带源码的包换成四个分项参数。"""
    extras = build_extras.from_env({ENV_COLLECT: "pkg_a", ENV_COLLECT_NO_SOURCE: "mh_pkg"})
    assert extras.collect_no_source == ("mh_pkg",)
    command = _command(extras)
    assert command[-11:] == [
        "--collect-all",
        "pkg_a",
        "--collect-submodules",
        "mh_pkg",
        "--collect-data",
        "mh_pkg",
        "--collect-binaries",
        "mh_pkg",
        "--copy-metadata",
        "mh_pkg",
        "app/main.py",
    ]
    assert ["--collect-all", "mh_pkg"] not in [command[i : i + 2] for i in range(len(command) - 1)]


@pytest.mark.parametrize("key", [ENV_COLLECT, ENV_COLLECT_NO_SOURCE])
@pytest.mark.parametrize("bad", ["pkg-a", "pkg a", "../x", "pkg;rm"])
def test_invalid_package_names_fail(key: str, bad: str) -> None:
    with pytest.raises(SystemExit):
        build_extras.from_env({key: bad})


def test_missing_paths_fail(tmp_path: Path) -> None:
    with pytest.raises(SystemExit):
        build_extras.from_env({ENV_EXTRA_WHEELS: str(tmp_path / "missing.whl")})
    with pytest.raises(SystemExit):
        build_extras.from_env({ENV_EXTRA_REQUIREMENTS: str(tmp_path / "missing.txt")})


def _inputs(tmp_path: Path, wheel_bytes: bytes = b"wheel") -> Extras:
    wheel = tmp_path / "pkg-0.1.0-py3-none-any.whl"
    wheel.write_bytes(wheel_bytes)
    requirements = tmp_path / "req.txt"
    requirements.write_text("dep==1.0 --hash=sha256:00\n", encoding="utf-8")
    return build_extras.from_env(
        {ENV_EXTRA_WHEELS: os.pathsep.join([str(wheel)]), ENV_EXTRA_REQUIREMENTS: str(requirements)}
    )


class _Venv:
    def __init__(self, root: Path) -> None:
        self.dir = root / "venv"
        self.dir.mkdir()
        self.base = root / "requirements-build.txt"
        self.base.write_text("httpx\n", encoding="utf-8")
        self.rebuilt = 0
        self.ran: list[list[str]] = []

    def ensure(self) -> None:
        self.dir.mkdir(exist_ok=True)
        self.rebuilt += 1

    def apply(self, extras: Extras) -> None:
        build_extras.apply(
            extras,
            self.dir,
            Path("pip"),
            self.ensure,
            self.base,
            run=lambda cmd: self.ran.append(list(cmd)),
            versions=lambda _pip: {},
        )

    @property
    def stamp(self) -> Path:
        return self.dir / build_extras.EXTRAS_STAMP_NAME


def test_install_order_and_stamp(tmp_path: Path) -> None:
    extras = _inputs(tmp_path)
    venv = _Venv(tmp_path)
    venv.apply(extras)
    assert venv.rebuilt == 0
    assert venv.ran[0][1:5] == ["install", "--no-cache-dir", "--require-hashes", "-r"]
    assert "--no-deps" in venv.ran[1] and venv.ran[1][-1].endswith(".whl")
    assert venv.stamp.read_text(encoding="utf-8") == build_extras.fingerprint(extras, venv.base)

    venv.ran.clear()
    venv.apply(extras)
    assert venv.ran == [] and venv.rebuilt == 0


def test_changed_inputs_rebuild_the_venv(tmp_path: Path) -> None:
    venv = _Venv(tmp_path)
    venv.apply(_inputs(tmp_path, b"v1"))
    (venv.dir / "leftover").write_text("x", encoding="utf-8")
    venv.apply(_inputs(tmp_path, b"v2"))
    assert venv.rebuilt == 1
    assert not (venv.dir / "leftover").exists()


def test_changed_base_requirements_rebuild_the_venv(tmp_path: Path) -> None:
    extras = _inputs(tmp_path)
    venv = _Venv(tmp_path)
    venv.apply(extras)
    venv.ran.clear()
    venv.base.write_text("httpx==0.28.1\n", encoding="utf-8")
    venv.apply(extras)
    assert venv.rebuilt == 1
    assert len(venv.ran) == 2


def test_constraints_pin_the_base_before_extras(tmp_path: Path) -> None:
    constraints = tmp_path / "constraints.txt"
    constraints.write_text("fastapi==0.165.2\n", encoding="utf-8")
    plain = _inputs(tmp_path)
    extras = Extras(plain.wheels, plain.requirements, constraints=constraints)
    assert build_extras.from_env({ENV_BASE_CONSTRAINTS: str(constraints)}).constraints == constraints
    venv = _Venv(tmp_path)
    venv.apply(extras)
    assert venv.ran[0][-4:] == ["-r", str(venv.base), "-c", str(constraints)]
    assert "--require-hashes" in venv.ran[1]
    assert build_extras.fingerprint(extras, venv.base) != build_extras.fingerprint(plain, venv.base)
    # 约束一改就重建。
    venv.ran.clear()
    constraints.write_text("fastapi==0.166.0\n", encoding="utf-8")
    venv.apply(extras)
    assert venv.rebuilt == 1 and len(venv.ran) == 3


def test_comment_only_requirements_are_not_installed(tmp_path: Path) -> None:
    requirements = tmp_path / "lock.txt"
    requirements.write_text("# generated\n\n   # nothing yet\n", encoding="utf-8")
    wheel = tmp_path / "pkg-0.1.0-py3-none-any.whl"
    wheel.write_bytes(b"w")
    extras = build_extras.from_env({ENV_EXTRA_WHEELS: str(wheel), ENV_EXTRA_REQUIREMENTS: str(requirements)})
    commands = build_extras.install_commands(extras, Path("pip"))
    assert len(commands) == 1 and "--no-deps" in commands[0]


def test_version_changes_must_be_declared(tmp_path: Path) -> None:
    lock = tmp_path / "lock.txt"
    lock.write_text(
        "# overrides-sidecar: Tenacity 9.2.1 -> 9.1.4 (google-genai<9.2)\ntenacity==9.1.4 --hash=sha256:00\n",
        encoding="utf-8",
    )
    declared = build_extras.declared_overrides(lock)
    assert declared == {"tenacity": ("9.2.1", "9.1.4")}
    before = {"tenacity": "9.2.1", "httpx": "0.29.0", "typing_extensions": "4.16.0"}
    ok = {"tenacity": "9.1.4", "httpx": "0.29.0", "typing-extensions": "4.16.0", "openai": "2.54.0"}
    assert build_extras.undeclared_changes(before, ok, declared) == []
    bad = {**ok, "httpx": "0.28.1"}
    assert build_extras.undeclared_changes(before, bad, declared) == ["httpx 0.29.0 -> 0.28.1"]
    # 声明的旧版本对不上（基础依赖已经漂了）也算没声明。
    drifted = {**before, "tenacity": "9.2.2"}
    assert build_extras.undeclared_changes(drifted, ok, declared) == ["tenacity 9.2.2 -> 9.1.4"]
    removed = {key: value for key, value in ok.items() if key != "httpx"}
    assert build_extras.undeclared_changes(before, removed, declared) == ["httpx 0.29.0 -> (removed)"]
    assert build_extras.stale_overrides(before, ok, declared) == []
    assert build_extras.stale_overrides(before, before, declared) == ["tenacity"]


def test_undeclared_change_fails_the_build_and_keeps_pending(tmp_path: Path) -> None:
    venv = _Venv(tmp_path)
    seen = iter([{"httpx": "0.29.0"}, {"httpx": "0.28.1"}])
    with pytest.raises(SystemExit):
        build_extras.apply(
            _inputs(tmp_path),
            venv.dir,
            Path("pip"),
            venv.ensure,
            venv.base,
            run=lambda _c: None,
            versions=lambda _p: next(seen),
        )
    assert venv.stamp.read_text(encoding="utf-8") == build_extras.PENDING_STAMP


def test_stamp_without_variables_rebuilds_clean(tmp_path: Path) -> None:
    venv = _Venv(tmp_path)
    venv.apply(_inputs(tmp_path))
    venv.ran.clear()
    venv.apply(Extras())
    assert venv.rebuilt == 1
    assert not venv.stamp.exists()
    assert venv.ran == []


def test_interrupted_install_leaves_a_pending_stamp(tmp_path: Path) -> None:
    venv = _Venv(tmp_path)

    def boom(_cmd: object) -> None:
        raise RuntimeError("pip failed")

    with pytest.raises(RuntimeError):
        build_extras.apply(
            _inputs(tmp_path), venv.dir, Path("pip"), venv.ensure, venv.base, run=boom, versions=lambda _p: {}
        )
    assert venv.stamp.read_text(encoding="utf-8") == build_extras.PENDING_STAMP
    venv.apply(Extras())
    assert venv.rebuilt == 1
