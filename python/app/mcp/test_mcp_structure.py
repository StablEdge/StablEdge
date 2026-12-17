"""``app.mcp`` 是纯 Python 包：不得 import langchain / langgraph（MCP 设计 §12.4）。"""

from __future__ import annotations

import ast
import unittest
from pathlib import Path

_PACKAGE_DIR = Path(__file__).resolve().parent
_FORBIDDEN_ROOTS = ("langchain", "langchain_core", "langgraph")


def _imported_roots(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    roots: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            roots.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            roots.add(node.module.split(".")[0])
    return roots


class McpStructureTests(unittest.TestCase):
    def test_no_framework_imports(self) -> None:
        offenders = {
            path.name: sorted(root for root in _imported_roots(path) if root.startswith(_FORBIDDEN_ROOTS))
            for path in _PACKAGE_DIR.glob("*.py")
        }
        self.assertEqual({name: roots for name, roots in offenders.items() if roots}, {})

    def test_package_only_imports_app_mcp_from_the_app(self) -> None:
        """包内只依赖自身；宿主地址与回环客户端在函数里懒加载（``gateway.default_gateway``）。"""
        for path in _PACKAGE_DIR.glob("*.py"):
            if path.name.startswith("test_"):
                continue
            tree = ast.parse(path.read_text(encoding="utf-8"))
            top_level = [node for node in tree.body if isinstance(node, ast.ImportFrom) and node.module]
            app_modules = [node.module for node in top_level if node.module and node.module.startswith("app.")]
            self.assertTrue(all(module.startswith("app.mcp") for module in app_modules), (path.name, app_modules))


if __name__ == "__main__":
    unittest.main()
