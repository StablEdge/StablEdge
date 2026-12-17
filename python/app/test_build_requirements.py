"""打包依赖清单不能漏掉运行时必需的包。

PyInstaller 用的是只装 ``requirements-build.txt`` 的干净 venv；只写进 ``requirements.txt`` 的包
在开发环境能用、打包版却 ``ModuleNotFoundError``（曾经的 ``pathspec``：历史里一出现文件路径，
每次请求都 500）。新增的依赖要么同时写进打包清单，要么在下面登记为打包版可缺的可选依赖。
"""

from __future__ import annotations

import ast
import re
import sys
from pathlib import Path

ROOT = Path(__file__).parent.parent

#: 导入名与发行包名不同的第三方包。
IMPORT_TO_DIST = {"lark_oapi": "lark-oapi", "python_socks": "python-socks"}

#: 打包版刻意不带的依赖：使用处都是按需导入，缺了只降级、不报错。
OPTIONAL_IN_BUNDLE = {
    "lancedb": "知识库向量库，kb_routes 按需导入，缺时知识库不可用",
    "tantivy": "知识库全文检索，随 lancedb 一起按需导入",
    "sentence-transformers": "知识库本地向量模型，按需导入",
    "tiktoken": "知识库分块计数，缺时 chunker 退到估算",
    # sidecar 不 import 这两个：它们只被内置 pdf 技能脚本使用，脚本由宿主用内置解释器
    # （src-tauri/resources/python）运行，那边的预装由 check-python-office-libs 把关。
    "pypdf": "内置 pdf 技能脚本（合并 / 拆分）用，跑在内置解释器里，sidecar 包不需要",
    "pdfplumber": "内置 pdf 技能脚本（表格提取）用，跑在内置解释器里，sidecar 包不需要",
}


def _names(path: Path) -> set[str]:
    names = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            names.add(re.split(r"[<>=!~\[; ]", line, maxsplit=1)[0].lower().replace("_", "-"))
    return names


def test_runtime_requirements_are_bundled_or_declared_optional() -> None:
    runtime = _names(ROOT / "requirements.txt")
    bundled = _names(ROOT / "requirements-build.txt")
    missing = sorted(runtime - bundled - set(OPTIONAL_IN_BUNDLE))
    assert not missing, f"requirements-build.txt 缺少 {missing}；打包版会 ModuleNotFoundError"


def _third_party_imports(package: Path) -> set[str]:
    """包里（不含测试）所有 import 的顶层第三方模块，含函数内的延迟导入。"""
    found: set[str] = set()
    for path in package.rglob("*.py"):
        if path.name.startswith("test_"):
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                found.update(alias.name.split(".")[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
                found.add(node.module.split(".")[0])
    return {name for name in found if name not in sys.stdlib_module_names and name != package.name}


def test_every_connector_import_is_in_the_bundle() -> None:
    # 连接器的依赖大多在函数里才 import，只在用户真的接入、收发媒体时才炸。cryptography 曾经就
    # 这样漏了：开发环境里是传递依赖，打包版微信收发图片 / 文件全部失败。
    bundled = _names(ROOT / "requirements-build.txt")
    imported = _third_party_imports(ROOT / "connector_app")
    missing = sorted(
        name for name in imported if IMPORT_TO_DIST.get(name, name).lower().replace("_", "-") not in bundled
    )
    assert not missing, f"连接器导入了 {missing}，但 requirements-build.txt 里没有"


def test_optional_list_has_no_stale_entries() -> None:
    runtime = _names(ROOT / "requirements.txt")
    bundled = _names(ROOT / "requirements-build.txt")
    stale = sorted(name for name in OPTIONAL_IN_BUNDLE if name not in runtime or name in bundled)
    assert not stale, f"OPTIONAL_IN_BUNDLE 里的 {stale} 已不需要登记"
