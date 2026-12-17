from __future__ import annotations

import asyncio
import threading

import pytest

from app.skills import registry, shared_async


@pytest.fixture
def fresh_registry(monkeypatch):
    """每个用例从「单例未建」开始，扫描结果由用例给。"""
    monkeypatch.setattr(registry, "_shared_registry", None)
    monkeypatch.setattr(registry, "_on_reload_callbacks", [])
    scans: list[int] = []

    def fake_scan():
        scans.append(threading.get_ident())
        return [], [f"scan-{len(scans)}"]

    monkeypatch.setattr(shared_async, "_scan", fake_scan)
    return scans


@pytest.mark.asyncio
async def test_first_build_scans_off_the_event_loop(fresh_registry) -> None:
    built = await shared_async.ensure_shared_registry()

    assert fresh_registry and fresh_registry[0] != threading.get_ident()
    assert registry.get_shared_registry() is built
    assert built.list_diagnostics() == ["scan-1"]
    # 建好以后不再扫描。
    assert await shared_async.ensure_shared_registry() is built
    assert len(fresh_registry) == 1


@pytest.mark.asyncio
async def test_concurrent_first_builds_scan_once(fresh_registry) -> None:
    first, second = await asyncio.gather(
        shared_async.ensure_shared_registry(),
        shared_async.ensure_shared_registry(),
    )

    assert first is second
    assert len(fresh_registry) == 1


@pytest.mark.asyncio
async def test_reload_rescans_in_a_thread_and_fires_callbacks(fresh_registry) -> None:
    built = await shared_async.ensure_shared_registry()
    fired: list[str] = []
    registry.on_registry_reload(lambda: fired.append("reload"))

    count = await shared_async.shared_reload_async()

    assert count == 0
    assert registry.get_shared_registry() is built
    assert built.list_diagnostics() == ["scan-2"]
    assert fired == ["reload"]
    assert all(ident != threading.get_ident() for ident in fresh_registry)


@pytest.mark.asyncio
async def test_request_reload_on_the_loop_runs_in_background(fresh_registry) -> None:
    await shared_async.ensure_shared_registry()

    shared_async.request_shared_reload()
    assert len(fresh_registry) == 1  # 只排了任务，没在当前调用里扫描
    await asyncio.gather(*shared_async._pending)

    assert len(fresh_registry) == 2


def test_request_reload_off_the_loop_stays_synchronous(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(registry, "shared_reload", lambda: calls.append("sync") or 0)

    shared_async.request_shared_reload()

    assert calls == ["sync"]
