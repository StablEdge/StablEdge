"""导出树 sidecar 的静态 import 检查（Me 导出树门禁的 python 项调用）。

`import app.main` 只覆盖启动时就加载的模块，路由和工具里的 import 要等用到才执行，剥离清单剥掉了还被
import 的文件时，导出树照样能启动，直到 sidecar-smoke 或用户点到才报 ModuleNotFoundError（Linux 彩排 r2）。
这里把 python/ 下所有非测试文件的 `import app.x` / `from app.x import y` 语句（含函数内的）都过一遍，
找出导出树里已经不存在的 app.* 模块。相对导入（`from .quota import x`、`from . import x`）按文件所在的包
换算成绝对名再查（Linux 彩排 r4 漏过 app.llm.proxy.quota）。按字符串 import 的不在这里看。

用法：python scripts/check-py-imports.py <仓库或导出树根目录>；有缺失时退出码 1。
"""

import ast
import sys
from pathlib import Path

SKIP_DIRS = ("build_venv/", "codegen_venv/", ".venv/")


def is_test(rel: str) -> bool:
    name = rel.rsplit("/", 1)[-1]
    return name.startswith("test_") or name == "conftest.py" or "/tests/" in "/" + rel


def module_exists(root: Path, mod: str) -> bool:
    p = root.joinpath(*mod.split("."))
    # 没有 __init__.py 的目录按命名空间包算（如 app/office_xlsx）
    return p.with_suffix(".py").is_file() or p.is_dir()


def package_of(rel: str, level: int) -> list[str]:
    """`rel`（相对 python/ 的文件路径）里 level 级相对导入的基准包。"""
    pkg = rel[: -len(".py")].split("/")[:-1]  # 文件所在的包（__init__.py 就是包本身）
    return pkg[: len(pkg) - (level - 1)]


def imported_modules(root: Path, rel: str, node: ast.AST) -> list[str]:
    """这条 import 语句要求存在的 app.* 模块（绝对名）。"""
    if isinstance(node, ast.Import):
        return [a.name for a in node.names]
    if not isinstance(node, ast.ImportFrom):
        return []
    if node.level == 0:
        # from app.x import y：y 可以是名字，只要 app.x 在就算在
        return [node.module] if node.module else []
    base = package_of(rel, node.level)
    if node.module:
        return [".".join(base + [node.module])]
    # from . import x：x 是子模块，或者是包 __init__.py 里的名字
    init = root.joinpath(*base, "__init__.py")
    init_text = init.read_text(encoding="utf-8-sig") if init.is_file() else ""
    return [
        ".".join(base + [a.name])
        for a in node.names
        if not module_exists(root, ".".join(base + [a.name]))
        and a.name not in init_text
    ]


def missing_imports(root: Path) -> dict[str, list[str]]:
    hits: dict[str, list[str]] = {}
    for f in sorted(root.rglob("*.py")):
        rel = f.relative_to(root).as_posix()
        if rel.startswith(SKIP_DIRS) or is_test(rel):
            continue
        tree = ast.parse(f.read_text(encoding="utf-8-sig"), filename=rel)
        for node in ast.walk(tree):
            for mod in imported_modules(root, rel, node):
                if mod.startswith("app.") and not module_exists(root, mod):
                    hits.setdefault(mod, []).append(f"{rel}:{node.lineno}")
    return hits


def main() -> int:
    if len(sys.argv) != 2:
        print("用法：python scripts/check-py-imports.py <根目录>", file=sys.stderr)
        return 2
    hits = missing_imports(Path(sys.argv[1]) / "python")
    for mod, where in sorted(hits.items()):
        print(f"缺模块 {mod}  <- {', '.join(where)}", file=sys.stderr)
    if hits:
        print(
            f"[check-py-imports] {len(hits)} 个 app.* 模块被 import 但不存在",
            file=sys.stderr,
        )
        return 1
    print("[check-py-imports] OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
