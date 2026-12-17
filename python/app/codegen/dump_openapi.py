"""Stable OpenAPI schema dump entry for P1-5 Phase 3.

用途：为 `openapi-typescript` 产出 `src/generated/sidecar.ts` 提供**无副作用、
无外部依赖**的 OpenAPI JSON。

约束（与 `docs/改造切片清单.md`、`docs/工程化落地标准.md` 对齐）：

- 纯导出：**不启动** uvicorn，**不绑定端口**，**不触发** LanceDB 连接或
  任何外部网络调用。`app.main` 在 import 期仅挂路由、注册中间件；
  `kb_routes.py` 里 `KnowledgeStore` / `KBSearchService` 已按 lazy import
  处理，CI / 任意开发机上只要装了 `fastapi` / `pydantic` / `python-
  multipart` 就能跑本脚本。
- 输出可 diff：JSON 使用 2-space 缩进 + `sort_keys=False`——保留 FastAPI
  产出的插入顺序（路由 + pydantic 模型定义顺序），对 codegen 产物的稳定
  性更有利（两次相同代码的 regen 应当 0 diff）。
- 范围裁剪：本轮 P1-5 Phase 3 显式把 `/api/v1/agent/*`（SSE）排除在
  生成面之外——见 `_prune_out_of_scope`。这样 `src/generated/sidecar.ts`
  不会把"还没做类型收口"的面伪装成"已治理"；Phase 4 / 后续 events
  专项再把这些路径接回来。
- CLI 契约：`--out <path>` 写文件，否则写 stdout（UTF-8，无 BOM），
  `exit 0` 表示成功；失败时把堆栈写到 stderr，`exit 1`，不污染 stdout。

用法：

    python -m app.codegen.dump_openapi            # 写 stdout
    python -m app.codegen.dump_openapi --out openapi.json
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

# Phase 3 显式排除在本轮 sidecar HTTP 收口范围外的路径前缀。
#
# 这些路由依然由 FastAPI app 正常注册 / 对外服务，只是不进入前端
# `src/generated/sidecar.ts` 的类型生成面——避免把"还没有 Pydantic
# 契约收口、返回形态接近裸 `object` / SSE"的面伪装成"已治理"。
#
# 对应 `docs/改造切片清单.md` P1-5 Phase 3 范围一节里"超出本轮范围"
# 的口径：`agent` 走 SSE，要留到 Phase 4（或者 Phase 5 的 events 专项）
# 再统一收口。
_OUT_OF_SCOPE_PATH_PREFIXES: tuple[str, ...] = ("/api/v1/agent",)


def _build_spec() -> dict:
    from app.main import app

    return app.openapi()


def _collect_refs(node: Any, refs: set[str]) -> None:
    """递归收集 `{"$ref": "#/components/schemas/X"}` 指向的 schema 名。"""
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/components/schemas/"):
            refs.add(ref[len("#/components/schemas/") :])
        for value in node.values():
            _collect_refs(value, refs)
    elif isinstance(node, list):
        for item in node:
            _collect_refs(item, refs)


def _prune_out_of_scope(spec: dict) -> None:
    """就地裁剪 OpenAPI spec：剔除范围外路径 + 清理未再被引用的 schemas。

    - `paths`：按 `_OUT_OF_SCOPE_PATH_PREFIXES` 过滤
    - `components.schemas`：从保留的 paths 开始做可达性分析，
      把不再被任何路径/schema 引用的条目删掉，保证前端生成物不会
      遗留 `AnswerQuestionRequest` / `MessageRequest` 等仅属于
      范围外路由的模型。
    """
    paths = spec.get("paths") or {}
    kept_paths: dict[str, Any] = {
        path: item
        for path, item in paths.items()
        if not any(path.startswith(prefix) for prefix in _OUT_OF_SCOPE_PATH_PREFIXES)
    }
    spec["paths"] = kept_paths

    components = spec.get("components")
    if not isinstance(components, dict):
        return
    schemas = components.get("schemas")
    if not isinstance(schemas, dict) or not schemas:
        return

    frontier: set[str] = set()
    _collect_refs(kept_paths, frontier)

    reachable: set[str] = set()
    while frontier:
        next_frontier: set[str] = set()
        for name in frontier:
            if name in reachable or name not in schemas:
                continue
            reachable.add(name)
            found: set[str] = set()
            _collect_refs(schemas[name], found)
            next_frontier |= found - reachable
        frontier = next_frontier

    components["schemas"] = {name: schema for name, schema in schemas.items() if name in reachable}


def _serialize(spec: dict) -> str:
    return json.dumps(spec, ensure_ascii=False, indent=2, sort_keys=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="app.codegen.dump_openapi",
        description="Dump FastAPI sidecar OpenAPI JSON (no server, no side effects).",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Target file path. If omitted, writes to stdout.",
    )
    args = parser.parse_args(argv)

    try:
        spec = _build_spec()
        _prune_out_of_scope(spec)
    except Exception:  # pragma: no cover - surface full stack to stderr
        import traceback

        traceback.print_exc()
        return 1

    payload = _serialize(spec)

    if args.out is None:
        sys.stdout.write(payload)
        sys.stdout.flush()
        return 0

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(payload, encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
