"""内置技能的 Python 依赖声明（约定见 ``docs/builtin-skill-python-deps.md``）。

发版时 ``scripts/install-skill-python-deps.mjs`` 按这些声明把依赖装进内置解释器，再整体签名；
Windows 智能应用控制开着时，用户机器上现装的扩展模块没有签名、加载会被拦。所以：

- 技能脚本 import 的每个第三方模块都必须在本技能的 ``requirements.txt`` 里声明（静态扫描，含函数内导入）；
- 每一行都钉死版本（``==``），传递依赖钉在 ``scripts/skill-python-deps.constraints.txt``；
- 同一个包在各处只能钉同一个版本。
"""

from __future__ import annotations

import ast
import re
import sys
from pathlib import Path

import pytest

_PYTHON_ROOT = Path(__file__).resolve().parents[2]
_DESKTOP_ROOT = _PYTHON_ROOT.parent
BUILTIN_DIR = _PYTHON_ROOT / "app" / "skills" / "builtin"
REQUIREMENTS_FILE = "requirements.txt"
CONSTRAINTS_FILE = _DESKTOP_ROOT / "scripts" / "skill-python-deps.constraints.txt"
OFFICE_LIBS_CHECK = _DESKTOP_ROOT / "scripts" / "check-python-office-libs.mjs"

#: ``名字==版本``，可选行尾注释 ``# import: a, b`` 写出与发行名不同的导入名。
_PINNED = re.compile(
    r"^(?P<dist>[A-Za-z0-9][A-Za-z0-9._-]*)==(?P<version>[^\s#;]+)\s*(?:#\s*import:\s*(?P<imports>[\w, ]+))?$"
)
_OFFICE_PIP = re.compile(r'pip:\s*"([^"]+)"')


def normalize(dist: str) -> str:
    """PEP 503 规范名：大小写、``-`` / ``_`` / ``.`` 不敏感。"""
    return re.sub(r"[-_.]+", "-", dist).lower()


def parse_declarations(path: Path) -> dict[str, tuple[str, set[str]]]:
    """规范名 → (版本, 导入名集合)。没注 ``import:`` 时导入名按发行名推（``-`` 换 ``_``）。

    不合约定的行直接报错，免得 pip 能装、检查却漏看。
    """
    found: dict[str, tuple[str, set[str]]] = {}
    for number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        match = _PINNED.match(line)
        if match is None:
            raise ValueError(f"{path}:{number} 必须写成「名字==版本」：{raw!r}")
        dist = match["dist"]
        imports = match["imports"]
        names = {name.strip() for name in imports.split(",") if name.strip()} if imports else set()
        found[normalize(dist)] = (match["version"], names or {dist.replace("-", "_").replace(".", "_").lower()})
    return found


def skill_dirs() -> list[Path]:
    return sorted(path for path in BUILTIN_DIR.iterdir() if path.is_dir() and not path.name.startswith("__"))


def third_party_imports(skill: Path) -> dict[str, set[str]]:
    """技能目录里所有 ``.py`` 导入的顶层第三方模块 → 出现的文件；排除标准库、相对导入和技能自带模块。"""
    local = {path.stem for path in skill.rglob("*.py")} | {path.name for path in skill.rglob("*") if path.is_dir()}
    found: dict[str, set[str]] = {}
    for path in skill.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
                names = [node.module]
            else:
                continue
            for name in names:
                top = name.split(".")[0]
                if top in sys.stdlib_module_names or top in local or top == "__future__":
                    continue
                found.setdefault(top, set()).add(path.relative_to(skill).as_posix())
    return found


def declared_imports(skill: Path) -> set[str]:
    path = skill / REQUIREMENTS_FILE
    if not path.exists():
        return set()
    return {name for _, names in parse_declarations(path).values() for name in names}


def all_declaration_files() -> list[Path]:
    return [path for skill in skill_dirs() if (path := skill / REQUIREMENTS_FILE).exists()]


def test_every_script_import_is_declared() -> None:
    missing: dict[str, dict[str, list[str]]] = {}
    for skill in skill_dirs():
        declared = declared_imports(skill)
        undeclared = {
            module: sorted(files) for module, files in third_party_imports(skill).items() if module not in declared
        }
        if undeclared:
            missing[skill.name] = undeclared
    assert not missing, (
        f"内置技能脚本导入了未声明的第三方模块：{missing}。写进该技能的 {REQUIREMENTS_FILE}（钉版本），"
        "否则装机后要现场 pip，开着智能应用控制的机器上加载会被拦"
    )


def test_every_line_is_pinned() -> None:
    files = [*all_declaration_files(), CONSTRAINTS_FILE]
    assert len(files) > 1, "至少应有一个技能声明了依赖"
    for path in files:
        assert parse_declarations(path), f"{path} 是空的"


def test_each_package_is_pinned_to_one_version() -> None:
    versions: dict[str, set[str]] = {}
    for path in all_declaration_files():
        for dist, (version, _) in parse_declarations(path).items():
            versions.setdefault(dist, set()).add(version)
    conflicts = {dist: sorted(found) for dist, found in versions.items() if len(found) > 1}
    assert not conflicts, f"同一个包在不同技能里钉了不同版本：{conflicts}"
    overlap = sorted(set(versions) & set(parse_declarations(CONSTRAINTS_FILE)))
    assert not overlap, f"{overlap} 已是技能的直接依赖，从约束文件里删掉，只在一处钉版本"


def test_release_office_check_only_names_declared_packages() -> None:
    # 发版检查 check-python-office-libs 真正 import 一遍的库，必须都在预装声明里，否则检查必挂。
    declared = {dist for path in all_declaration_files() for dist in parse_declarations(path)}
    checked = {normalize(name) for name in _OFFICE_PIP.findall(OFFICE_LIBS_CHECK.read_text(encoding="utf-8"))}
    assert checked, "没从 check-python-office-libs.mjs 读到库名，正则需要跟着改"
    assert checked <= declared, f"{sorted(checked - declared)} 没有内置技能声明"


def test_parse_declarations_reads_pins_and_import_names(tmp_path: Path) -> None:
    path = tmp_path / REQUIREMENTS_FILE
    path.write_text(
        "# 注释\n\nPyYAML==6.0.3  # import: yaml\npdfminer.six==20260107\nfoo-bar==1.0 # import: a, b\n",
        encoding="utf-8",
    )
    assert parse_declarations(path) == {
        "pyyaml": ("6.0.3", {"yaml"}),
        "pdfminer-six": ("20260107", {"pdfminer_six"}),
        "foo-bar": ("1.0", {"a", "b"}),
    }


@pytest.mark.parametrize("line", ["pypdf", "pypdf>=6", "pypdf==6 ; python_version<'4'", "-r other.txt"])
def test_parse_declarations_rejects_unpinned_lines(tmp_path: Path, line: str) -> None:
    path = tmp_path / REQUIREMENTS_FILE
    path.write_text(f"{line}\n", encoding="utf-8")
    with pytest.raises(ValueError):
        parse_declarations(path)


def test_import_scan_skips_stdlib_relative_and_local_modules(tmp_path: Path) -> None:
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    (scripts / "helper.py").write_text("X = 1\n", encoding="utf-8")
    (scripts / "main.py").write_text(
        "import json, os.path\nfrom . import sibling\nfrom helper import X\nimport pypdfium2 as pdfium\n"
        "def lazy():\n    from yaml import safe_load\n",
        encoding="utf-8",
    )
    assert third_party_imports(tmp_path) == {"pypdfium2": {"scripts/main.py"}, "yaml": {"scripts/main.py"}}
