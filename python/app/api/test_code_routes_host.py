"""Q315：`/code/run` 转发宿主 `/secure/code/run`，带判封顶用的 thread；宿主不可达一律拒绝、不回落本地执行。"""

from __future__ import annotations

import ast
from pathlib import Path
from typing import Any

import pytest

from app.api import code_routes
from app.api.code_routes import (
    HOST_CODE_RUN_ROUTE,
    HOST_UNREACHABLE_CODE,
    CodeRunRequest,
    host_payload,
    parse_host_reply,
    run_code,
)
from app.issues_gate.gate_thread import GATE_THREAD_ID_FIELD

THREAD = "thread-agent"
#: 旧的 sidecar 本地执行实现：只给测试用，生产路由 / 工具路径调不到（Q315）。
LOCAL_ONLY = frozenset({"run_locally", "_run_in_subprocess"})
APP_ROOT = Path(__file__).resolve().parents[1]
CODE_ROUTES = Path(code_routes.__file__).resolve()


class _Resp:
    def __init__(self, status: int, body: Any) -> None:
        self.status_code = status
        self.is_error = status >= 400
        self._body = body

    def json(self) -> Any:
        return self._body


class _Client:
    def __init__(self, resp: _Resp | Exception, seen: list[tuple[str, dict[str, Any]]]) -> None:
        self._resp = resp
        self._seen = seen

    async def __aenter__(self) -> _Client:
        return self

    async def __aexit__(self, *_: object) -> None:
        return None

    async def post(self, url: str, *, json: dict[str, Any], timeout: float) -> _Resp:
        self._seen.append((url, json))
        if isinstance(self._resp, Exception):
            raise self._resp
        return self._resp


def _patch(monkeypatch: pytest.MonkeyPatch, resp: _Resp | Exception) -> list[tuple[str, dict[str, Any]]]:
    seen: list[tuple[str, dict[str, Any]]] = []
    monkeypatch.setattr(code_routes, "loopback_client", lambda: _Client(resp, seen))
    monkeypatch.setattr(code_routes, "gate_thread_id", lambda: THREAD)
    monkeypatch.setattr("app.issues_gate.gate_thread.fs_scope_thread_id", lambda: THREAD)

    def _no_local(*_: object, **__: object) -> None:
        raise AssertionError("不得回落到 sidecar 本地执行")

    monkeypatch.setattr(code_routes, "_run_in_subprocess", _no_local)
    return seen


def test_payload_carries_thread_and_gate_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(code_routes, "gate_thread_id", lambda: THREAD)
    monkeypatch.setattr("app.issues_gate.gate_thread.fs_scope_thread_id", lambda: THREAD)
    payload = host_payload(CodeRunRequest(code="output = 1", input={"x": 1}))
    assert payload["thread_id"] == THREAD
    assert payload[GATE_THREAD_ID_FIELD] == THREAD
    assert payload["code"] == "output = 1"
    assert payload["input"] == {"x": 1}


@pytest.mark.asyncio
async def test_success_is_forwarded_to_host(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = _patch(monkeypatch, _Resp(200, {"ok": True, "output": 42}))
    result = await run_code(CodeRunRequest(code="output = 42"))
    assert result.data.output == 42
    assert seen and seen[0][0].endswith(HOST_CODE_RUN_ROUTE)


@pytest.mark.asyncio
async def test_host_denial_is_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    denied = {"ok": False, "code": HOST_UNREACHABLE_CODE, "message": f"{HOST_UNREACHABLE_CODE}: 外部任务"}
    _patch(monkeypatch, _Resp(200, denied))
    result = await run_code(CodeRunRequest(code="output = 1"))
    assert result.success is False
    assert HOST_UNREACHABLE_CODE in result.error


@pytest.mark.asyncio
@pytest.mark.parametrize("resp", [_Resp(500, {}), _Resp(200, "garbage"), OSError("down")])
async def test_unreachable_host_fails_closed(monkeypatch: pytest.MonkeyPatch, resp: _Resp | Exception) -> None:
    _patch(monkeypatch, resp)
    result = await run_code(CodeRunRequest(code="output = 1"))
    assert result.success is False
    assert HOST_UNREACHABLE_CODE in result.error


def test_reply_without_ok_flag_is_denied() -> None:
    assert parse_host_reply({"output": 1}).success is False


def _names(node: ast.AST) -> set[str]:
    found: set[str] = set()
    for sub in ast.walk(node):
        if isinstance(sub, ast.Name):
            found.add(sub.id)
        elif isinstance(sub, ast.Attribute):
            found.add(sub.attr)
        elif isinstance(sub, ast.alias):
            found.add(sub.name.rsplit(".", 1)[-1])
    return found


def test_production_modules_never_reference_local_execution() -> None:
    """除 ``code_routes`` 自身与测试文件外，生产代码里没有任何地方 import / 引用本地执行实现。"""
    offenders: list[str] = []
    for path in APP_ROOT.rglob("*.py"):
        if path.resolve() == CODE_ROUTES or path.name.startswith("test_") or path.name == "conftest.py":
            continue
        hit = _names(ast.parse(path.read_text(encoding="utf-8"))) & LOCAL_ONLY
        if hit:
            offenders.append(f"{path.relative_to(APP_ROOT)}: {sorted(hit)}")
    assert offenders == []


def test_router_entry_cannot_reach_local_execution() -> None:
    """``code_routes`` 里只有本地执行实现自己引用彼此；路由入口及其调用的函数都不引用。"""
    tree = ast.parse(CODE_ROUTES.read_text(encoding="utf-8"))
    funcs = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef | ast.AsyncFunctionDef)}
    assert LOCAL_ONLY <= funcs.keys()
    for name, node in funcs.items():
        if name in LOCAL_ONLY:
            continue
        assert not (_names(node) & LOCAL_ONLY), f"{name} 引用了本地执行实现"
    top_level = [n for n in tree.body if not isinstance(n, ast.FunctionDef | ast.AsyncFunctionDef)]
    assert not any(_names(n) & LOCAL_ONLY for n in top_level), "模块顶层不得引用本地执行实现"
    route = next(r for r in code_routes.router.routes if getattr(r, "path", "") == "/run")
    assert route.endpoint is run_code


@pytest.mark.asyncio
async def test_run_code_never_calls_local_execution(monkeypatch: pytest.MonkeyPatch) -> None:
    """生产入口跑一遍成功 / 拒绝 / 不可达：本地执行实现一次都没被调用。"""
    calls: list[str] = []

    async def _local(*_: object, **__: object) -> None:
        calls.append("run_locally")

    for resp in (_Resp(200, {"ok": True, "output": 1}), _Resp(200, {"ok": False, "message": "x"}), OSError("down")):
        _patch(monkeypatch, resp)
        monkeypatch.setattr(code_routes, "run_locally", _local)
        await run_code(CodeRunRequest(code="output = 1"))
    assert calls == []
