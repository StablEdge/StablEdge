"""白名单可选项路由：清单确实来自真正 bind 给模型的那份工具表。"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import tool_catalog_routes


def _options() -> list[dict]:
    app = FastAPI()
    app.include_router(tool_catalog_routes.router)
    resp = TestClient(app).get("/unattended-allowlist")

    assert resp.status_code == 200
    body = resp.json()
    assert body["success"]
    return body["data"]


def test_serves_the_live_tool_surface_not_a_hand_written_list():
    names = {option["name"] for option in _options()}

    # 领域名与细粒度名各取一个：清单塌成单粒度就等于白名单表达力退化。
    assert {"terminal", "shell_execute", "text_file", "read", "web_search"} <= names
    # 恒放行 / 画布专属工具不该出现在这个面的清单里。
    assert "ask_user" not in names
    assert "graph_add_node" not in names


def test_every_option_carries_what_the_picker_needs_to_render():
    for option in _options():
        assert option["tool"], option
        assert option["effect"], option
        assert option["baseline"] in {None, "read-only", "workspace-write"}, option


def test_route_is_reachable_on_the_generated_type_surface():
    """挂在 `/api/v1/agent` 下会被 codegen 排除，前端就拿不到生成类型。"""
    # 与 codegen 同一条管线（建 spec → 裁剪范围外路径），不依赖 FastAPI 内部的 `app.routes`：
    # 新版 FastAPI 惰性挂载子路由，`app.routes` 里是 _IncludedRouter，不再是扁平路由表。
    from app.codegen.dump_openapi import _build_spec, _prune_out_of_scope

    spec = _build_spec()
    _prune_out_of_scope(spec)
    paths = set(spec["paths"])
    assert "/api/v1/tools/unattended-allowlist" in paths
