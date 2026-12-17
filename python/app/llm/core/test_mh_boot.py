"""`core.mh_boot`：组件的打开、初始化结果、装卸到 `core.client`、配置代调。"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from app.ipc.pipe import PipeError, Registry
from app.llm.core import client as core_client
from app.llm.core import mh_boot
from app.llm.core.client import CoreError


class FakeMhError(Exception):
    """组件自己的 CoreError：和 sidecar 的同名类字段一样，但不是同一个类。"""

    def __init__(self, code: str, message: str = "", *, status: int = 500, retryable: bool | None = None) -> None:
        super().__init__(code)
        self.code, self.message, self.status, self.retryable, self.detail = code, message, status, retryable, None


class FakeCore:
    opened: list[tuple[Any, ...]] = []

    def __init__(self, reports: list[Any]) -> None:
        self.reports = reports
        self.closed = False
        self.config_calls: list[tuple[str, str, dict[str, Any]]] = []

    @classmethod
    def package(cls, *reports: Any, open_error: Exception | None = None) -> SimpleNamespace:
        holder = SimpleNamespace(core=None)

        def open_(*, config_path: Path, data_dir: Path, transport: Any, logger: Any = None) -> FakeCore:
            cls.opened.append((config_path, data_dir, transport))
            if open_error is not None:
                raise open_error
            holder.core = cls(list(reports))
            return holder.core

        return SimpleNamespace(
            MeCore=SimpleNamespace(open=open_), holder=holder, CoreError=FakeMhError, CallContext=SimpleNamespace
        )

    async def start(self) -> Any:
        return self._next()

    async def reinit(self) -> Any:
        return self._next()

    def _next(self) -> Any:
        report = self.reports.pop(0)
        if isinstance(report, Exception):
            raise report
        return report

    async def config_request(self, method: str, path: str, **kwargs: Any) -> Any:
        self.config_calls.append((method, path, kwargs))
        return SimpleNamespace(status=201, body={"id": "p-1"})

    async def aclose(self) -> None:
        self.closed = True


@pytest.fixture(autouse=True)
def _no_client() -> Iterator[None]:
    core_client.clear()
    FakeCore.opened.clear()
    yield
    core_client.clear()


def _host(package: Any) -> mh_boot.MeCoreHost:
    return mh_boot.MeCoreHost(
        config_path=Path("cfg.yaml"),
        data_dir=Path("data"),
        transport=httpx.MockTransport(lambda _request: httpx.Response(204)),
        loader=lambda: package,
    )


def _installed() -> bool:
    try:
        core_client.current()
    except CoreError:
        return False
    return True


def test_successful_start_installs_the_component() -> None:
    package = FakeCore.package({"ok": True, "version": "0.1.0"})

    async def go() -> tuple[dict[str, Any], bool]:
        host = _host(package)
        report = await host.start()
        return report, _installed()

    report, installed = asyncio.run(go())
    assert report == {"ok": True, "version": "0.1.0"}
    assert installed
    assert FakeCore.opened[0][:2] == (Path("cfg.yaml"), Path("data"))


def test_failed_reports_keep_the_component_code_and_do_not_install() -> None:
    db_too_new = SimpleNamespace(ok=False, code="ME_CORE_DB_TOO_NEW", message="newer database")
    package = FakeCore.package(db_too_new, {"ok": True, "version": "0.1.0"})

    async def go() -> list[tuple[dict[str, Any], bool]]:
        host = _host(package)
        first = await host.start()
        after_first = _installed()
        second = await host.reinit()
        return [(first, after_first), (second, _installed())]

    (first, first_installed), (second, second_installed) = asyncio.run(go())
    assert first == {"ok": False, "code": "ME_CORE_DB_TOO_NEW", "message": "newer database"}
    assert not first_installed
    assert second == {"ok": True, "version": "0.1.0"}
    assert second_installed
    assert len(FakeCore.opened) == 1


@pytest.mark.parametrize(
    ("package", "code"),
    [
        (FakeCore.package(open_error=CoreError("ME_CORE_CONFIG_INVALID", "bad yaml")), "ME_CORE_CONFIG_INVALID"),
        (FakeCore.package(RuntimeError("boom")), mh_boot.CODE_START_FAILED),
        (FakeCore.package({"ok": "yes"}), mh_boot.CODE_START_FAILED),
    ],
)
def test_start_failures_become_structured_reports(package: Any, code: str) -> None:
    report = asyncio.run(_host(package).start())
    assert report["ok"] is False and report["code"] == code


def test_missing_package_is_reported_and_reinit_retries_from_open() -> None:
    def missing() -> Any:
        raise ModuleNotFoundError("No module named 'stabledge_mh'")

    host = mh_boot.MeCoreHost(
        config_path=Path("c"),
        data_dir=Path("d"),
        transport=httpx.MockTransport(lambda _r: httpx.Response(204)),
        loader=missing,
    )
    first = asyncio.run(host.start())
    assert first["code"] == mh_boot.CODE_PACKAGE_MISSING

    package = FakeCore.package({"ok": True, "version": "0.1.0"})
    host._loader = lambda: package
    assert asyncio.run(host.reinit()) == {"ok": True, "version": "0.1.0"}


def test_config_request_passes_through_and_reports_business_status() -> None:
    package = FakeCore.package({"ok": True, "version": "0.1.0"})

    async def go() -> tuple[dict[str, Any], FakeCore]:
        host = _host(package)
        await host.start()
        reply = await host.config_request(
            {"method": "POST", "path": "/v1/config/providers", "body": {"id": "p-1"}, "query": None, "locale": "zh-CN"}
        )
        return reply, package.holder.core

    reply, core = asyncio.run(go())
    assert reply == {"status": 201, "body": {"id": "p-1"}}
    method, path, kwargs = core.config_calls[0]
    assert (method, path) == ("POST", "/v1/config/providers")
    assert kwargs == {"body": {"id": "p-1"}, "query": None, "locale": "zh-CN"}


def test_pipe_handlers_use_the_pipe_signature() -> None:
    package = FakeCore.package({"ok": True, "version": "0.1.0"}, {"ok": True, "version": "0.1.1"})

    async def go() -> tuple[dict[str, Any], dict[str, Any]]:
        host = _host(package)
        await host.start()
        handlers = host.pipe_handlers()
        assert set(handlers) == {mh_boot.METHOD_CONFIG_REQUEST, mh_boot.METHOD_CORE_REINIT}
        reply = await handlers[mh_boot.METHOD_CONFIG_REQUEST]({"method": "GET", "path": "/v1/config/status"}, None)
        report = await handlers[mh_boot.METHOD_CORE_REINIT]({}, None)
        return reply, report

    reply, report = asyncio.run(go())
    assert reply["status"] == 201
    assert report == {"ok": True, "version": "0.1.1"}


def test_register_pipe_registers_methods_component_and_maps_core_errors() -> None:
    registry = Registry()
    host = _host(FakeCore.package({"ok": True, "version": "0.1.0"}))
    mh_boot.register_pipe(host, registry)
    assert set(registry.methods) == {mh_boot.METHOD_CONFIG_REQUEST, mh_boot.METHOD_CORE_REINIT}
    assert registry.methods[mh_boot.METHOD_CORE_REINIT].cancellable is False
    assert registry.methods[mh_boot.METHOD_CONFIG_REQUEST].timeout_s == mh_boot.CONFIG_REQUEST_TIMEOUT_S
    assert registry.components[mh_boot.COMPONENT_NAME] == host.start

    # 组件没起来时配置代调回 ME_CORE_NOT_READY，过管道是 PipeError 而不是 PIPE_INTERNAL。
    handler = registry.methods[mh_boot.METHOD_CONFIG_REQUEST].handler
    with pytest.raises(PipeError) as info:
        asyncio.run(handler({"method": "GET", "path": "/v1/config/status"}, None))
    assert info.value.code == core_client.CODE_NOT_READY


def test_boot_from_env_builds_the_host_on_the_upstream_transport(tmp_path: Path) -> None:
    registry = Registry()
    host = mh_boot.boot_from_env({mh_boot.ENV_ME_CORE_DIR: str(tmp_path)}, registry)
    assert host is not None
    assert host._data_dir == tmp_path
    assert host._config_path == tmp_path / mh_boot.CONFIG_FILE_NAME
    assert type(host._transport).__name__ == "UpstreamTransport"
    assert set(registry.methods) == {mh_boot.METHOD_CONFIG_REQUEST, mh_boot.METHOD_CORE_REINIT}
    assert mh_boot.COMPONENT_NAME in registry.components


@pytest.mark.parametrize("environ", [{}, {mh_boot.ENV_ME_CORE_DIR: "relative/me-core"}])
def test_boot_from_env_without_a_dir_reports_a_failed_component(environ: dict[str, str]) -> None:
    registry = Registry()
    assert mh_boot.boot_from_env(environ, registry) is None
    assert registry.methods == {}
    report = asyncio.run(registry.components[mh_boot.COMPONENT_NAME]())
    assert report == {"ok": False, "code": mh_boot.CODE_DIR_MISSING, "message": report["message"]}


def test_config_request_before_start_is_not_ready() -> None:
    with pytest.raises(CoreError) as info:
        asyncio.run(_host(FakeCore.package()).config_request({"method": "GET", "path": "/v1/config/status"}))
    assert info.value.code == core_client.CODE_NOT_READY


@pytest.mark.parametrize("response", [(404, {"detail": "x"}), {"status": 404, "body": {"detail": "x"}}])
def test_config_reply_accepts_tuple_and_mapping(response: Any) -> None:
    assert mh_boot.config_reply(response) == {"status": 404, "body": {"detail": "x"}}


def test_config_reply_rejects_malformed_status() -> None:
    with pytest.raises(CoreError) as info:
        mh_boot.config_reply({"status": "200"})
    assert info.value.code == mh_boot.CODE_BAD_CONFIG_REPLY


def test_aclose_uninstalls_and_closes() -> None:
    package = FakeCore.package({"ok": True, "version": "0.1.0"})

    async def go() -> bool:
        host = _host(package)
        await host.start()
        await host.aclose()
        return _installed()

    assert asyncio.run(go()) is False
    assert package.holder.core.closed
