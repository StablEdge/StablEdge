"""`core.mh_boot` 对着真的 stabledge_mh wheel 走一遍（签名对接）。

wheel 不进 git：`src-tauri/resources/stabledge-mh/` 里没有时跳过。桩包和正式包都能跑。
正式包的运行依赖（sqlalchemy 等）由 ``node scripts/me-test-venv.mjs`` 按锁装进测试环境（维护者 12-11 定）；
wheel 在、依赖缺时启动那条直接失败并提示跑这个脚本，不跳过。
"""

from __future__ import annotations

import asyncio
import re
import sys
import zipfile
from collections.abc import Iterator
from importlib import metadata
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.llm.core import client as core_client
from app.llm.core import mh_boot

_BUNDLE = Path(__file__).resolve().parents[4] / "src-tauri" / "resources" / "stabledge-mh"
_WHEELS = sorted(_BUNDLE.glob("*.whl")) if _BUNDLE.is_dir() else []

pytestmark = pytest.mark.skipif(not _WHEELS, reason="stabledge_mh wheel not present")

_REQUIRES = re.compile(r"^Requires-Dist:\s*([A-Za-z0-9._-]+)")


def _missing_runtime_deps() -> list[str]:
    """wheel 声明的运行依赖（不含 extra）里当前环境没装的。"""
    if not _WHEELS:
        return []
    with zipfile.ZipFile(_WHEELS[0]) as wheel:
        name = next(n for n in wheel.namelist() if n.endswith(".dist-info/METADATA"))
        lines = wheel.read(name).decode("utf-8").splitlines()
    missing: list[str] = []
    for line in lines:
        matched = _REQUIRES.match(line)
        if matched is None or "extra ==" in line:
            continue
        try:
            metadata.version(matched.group(1))
        except metadata.PackageNotFoundError:
            missing.append(matched.group(1))
    return missing


@pytest.fixture
def package(tmp_path: Path) -> Iterator[Any]:
    target = tmp_path / "site"
    zipfile.ZipFile(_WHEELS[0]).extractall(target)
    sys.path.insert(0, str(target))
    try:
        yield __import__(mh_boot.MH_PACKAGE)
    finally:
        sys.path.remove(str(target))
        for name in [m for m in sys.modules if m == mh_boot.MH_PACKAGE or m.startswith(f"{mh_boot.MH_PACKAGE}.")]:
            del sys.modules[name]
        core_client.clear()


def test_public_names_cover_what_the_sidecar_uses(package: Any) -> None:
    assert {"MeCore", "CallContext", "CoreError", "StreamEvent", "UPSTREAM_AUTH_EXT"} <= set(package.__all__)
    for method in ("open", "start", "reinit", "aclose", "config_request", "messages", "messages_stream"):
        assert hasattr(package.MeCore, method), method


def test_start_config_and_reinit_against_the_wheel(package: Any, tmp_path: Path) -> None:
    missing = _missing_runtime_deps()
    if missing:
        pytest.fail(f"wheel runtime deps missing, run `node scripts/me-test-venv.mjs`: {', '.join(missing)}")

    async def go() -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
        host = mh_boot.MeCoreHost(
            config_path=tmp_path / "config.yaml",
            data_dir=tmp_path,
            transport=httpx.MockTransport(lambda _r: httpx.Response(204)),
            loader=lambda: package,
        )
        started = await host.start()
        reply = await host.config_request({"method": "GET", "path": "/v1/config/status", "locale": "zh-CN"})
        again = await host.reinit()
        await host.aclose()
        return started, reply, again

    started, reply, again = asyncio.run(go())
    assert started["ok"] is True and isinstance(started["version"], str)
    assert again["ok"] is True
    assert isinstance(reply["status"], int)
