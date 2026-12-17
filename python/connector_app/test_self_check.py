"""``--self-check`` 是打包门禁的唯一判据，它本身漏判就等于没有门禁。"""

import ast
import json
import sys
from pathlib import Path

import pytest

from connector_app import self_check

PACKAGE = Path(__file__).parent


def _lazy_third_party_imports() -> set[str]:
    """函数体里 import 的第三方模块全名——它们正是 PyInstaller 最容易漏、上线才炸的那一类。"""
    found: set[str] = set()
    for path in PACKAGE.rglob("*.py"):
        if path.name.startswith("test_"):
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for func in ast.walk(tree):
            if not isinstance(func, ast.FunctionDef | ast.AsyncFunctionDef):
                continue
            for node in ast.walk(func):
                if isinstance(node, ast.Import):
                    found.update(alias.name for alias in node.names)
                elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
                    found.add(node.module)
    return {
        name
        for name in found
        if name.split(".")[0] not in sys.stdlib_module_names and not name.startswith("connector_app")
    }


def test_every_lazy_import_is_registered_for_bundling_and_checking() -> None:
    # 不登记就既不会被 --hidden-import 打进去，也不会被自检验到——门禁在它身上形同虚设。
    unregistered = sorted(_lazy_third_party_imports() - set(self_check.RUNTIME_MODULES))
    assert not unregistered, f"请把 {unregistered} 加进 self_check.RUNTIME_MODULES"


def test_self_check_passes_when_everything_is_present(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # 只验判定逻辑，不验开发机装了哪些包：后者是对着打包产物跑的门禁的活。
    monkeypatch.setattr(self_check, "RUNTIME_MODULES", ("json",))
    assert self_check.run_self_check() == 0
    report = json.loads(capsys.readouterr().out)
    assert report == {"ok": True, "problems": []}


def test_a_missing_module_fails_the_check_and_is_named(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(self_check, "RUNTIME_MODULES", ("connector_app_definitely_missing_module",))
    assert self_check.run_self_check() == 1
    problems = json.loads(capsys.readouterr().out)["problems"]
    assert problems == ["connector_app_definitely_missing_module: ModuleNotFoundError"]


def test_a_broken_crypto_backend_fails_even_if_imports_succeed(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Python 外壳在、原生扩展不在时，import 能过而加解密会炸；这正是只验 import 抓不到的那种。
    from connector_app.providers import wechat_media

    def broken(_plaintext: bytes, _key: bytes) -> bytes:
        raise ModuleNotFoundError("cryptography.hazmat.bindings._rust")

    monkeypatch.setattr(self_check, "RUNTIME_MODULES", ())
    monkeypatch.setattr(wechat_media, "encrypt", broken)
    assert self_check.run_self_check() == 1
    problems = json.loads(capsys.readouterr().out)["problems"]
    assert problems == ["wechat media crypto: ModuleNotFoundError"]


def test_the_lark_worker_probe_starts_a_real_worker() -> None:
    # 源码态下走 ``-m connector_app.lark_worker``；冻结态走同一个函数，只是命令换成 ``--lark-worker``。
    assert self_check._worker_probe() is None


def test_a_worker_that_does_not_answer_fails_the_check(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from connector_app import lark_worker

    # 一个起得来、却不按协议答话的 worker（比如入口没被打进包，跑成了控制面）必须让门禁红。
    monkeypatch.setattr(lark_worker, "worker_command", lambda: [sys.executable, "-c", "print('hello')"])
    monkeypatch.setattr(self_check, "RUNTIME_MODULES", ())
    assert self_check.run_self_check() == 1
    problems = json.loads(capsys.readouterr().out)["problems"]
    assert problems == ["lark worker process: unexpected reply"]


def test_the_flag_is_recognised_only_when_passed() -> None:
    assert self_check.requested(["--self-check"])
    assert not self_check.requested([])
