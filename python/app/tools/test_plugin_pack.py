from __future__ import annotations

import json

import pytest

from app.plugins.pack_contracts import PluginPackResult
from app.tools import plugin_pack
from app.tools.plugin_pack import PluginPackToolInput


def test_plugin_pack_schema_requires_source_and_destination() -> None:
    schema = PluginPackToolInput.model_json_schema()
    assert set(schema["required"]) == {"action_name", "source_dir", "output_path"}


@pytest.mark.asyncio
async def test_plugin_pack_returns_host_result(monkeypatch: pytest.MonkeyPatch) -> None:
    expected = PluginPackResult(
        package_path="D:/out/demo.seplugin",
        plugin_id="com.example.demo",
        version="1.0.0",
        package_sha256="b" * 64,
    )

    class Proxy:
        def __init__(self, _base_url: str) -> None:
            pass

        async def plugin_pack(self, _request):
            return expected

    monkeypatch.setattr(plugin_pack, "RustSecurityProxy", Proxy)
    raw = await plugin_pack.PluginPackTool()._arun("打包示例插件", "D:/src/demo", expected.package_path)
    assert json.loads(raw)["plugin_id"] == expected.plugin_id
