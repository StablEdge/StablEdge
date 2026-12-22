"""Build Python sidecar into a single executable using PyInstaller.

Automatically creates a clean venv (build_venv/) with only the minimal
dependencies listed in requirements-build.txt so that PyInstaller produces
a small, fast binary without bundling the entire Anaconda/system env.
"""

import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# 顶层只用标准库，打包前的系统 Python 也导得进来。
import build_extras
from app.flavor import is_me_build
from connector_app.self_check import RUNTIME_MODULES as CONNECTOR_RUNTIME_MODULES
from connector_app.self_check import SELF_CHECK_FLAG as CONNECTOR_SELF_CHECK_FLAG
from macos_skill_overlay import apply_macos_overlay
from pdfium_compat_build import CompatBuildError, stage_for_pyinstaller

VENV_DIR = Path(__file__).parent / "build_venv"
REQ_FILE = Path(__file__).parent / "requirements-build.txt"
BUILTIN_SKILLS_DIR = Path(__file__).parent / "app" / "skills" / "builtin"
#: onefile 二进制首次启动要解压到临时目录，杀毒软件扫描时可能要十几秒。
CONNECTOR_SELF_CHECK_TIMEOUT_SECONDS = 120
#: 包内 PE 签名脚本（见 docs/release-signing.md「包内 PE 签名」）。
SIGN_BUNDLED_PE_SCRIPT = Path(__file__).parent.parent / "scripts" / "sign-bundled-pe.mjs"

# 两处 PyInstaller 共用。`--noupx`：sign_venv_binaries() 签过的 .pyd/.dll 要原样进包，UPX 压缩会改写
# 字节、签名作废（构建机上碰巧有 upx 就会自动启用）。不用 `--clean`：PyInstaller 6 在 Windows 上不 strip、
# 不 UPX 时 process_collected_binary 直接返回源路径、不经 bincache；bincache 本身也按源文件内容摘要做键，
# 签名后摘要变了不会拿到签名前的旧副本。`--clean` 还会清掉分析缓存，每次重打都全量分析。
ONEFILE_FLAGS = ["--onefile", "--noupx"]

# 内置 skill 目录整份进 PyInstaller datas，所以任何躺在里面的杂物都会进安装包。
# 曾经有一份过期的 plugin-creator.zip 被这样带了出去——一份与现行分册自相矛盾的
# 旧文档躺在用户机器上。这里挡掉编辑器/解释器/导出工具留下的东西；用排除法而不是
# 按后缀白名单，是为了不挡住将来 skill 合理需要的模板、数据等资源文件。
SKILL_BUNDLE_EXCLUDES = ("__pycache__", "*.pyc", "*.pyo", "*.zip", ".DS_Store", "Thumbs.db")

EXCLUDES = [
    "PyQt5",
    "PySide6",
    "PySide2",
    "PyQt6",
    "tkinter",
    "_tkinter",
    "matplotlib",
    "numpy",
    "pandas",
    "scipy",
    "sklearn",
    "IPython",
    "jupyter",
    "notebook",
    "nbformat",
    "nbconvert",
    "sphinx",
    "docutils",
    "babel",
    "pytest",
    "pylint",
    "astroid",
    "black",
    "yapf",
    # 注意:PIL/Pillow 不可排除——image_payload_store.py 靠它压缩多模态图片,
    # 缺失时大图(base64 超单图上限)会被静默跳过,模型收不到图(2026-06-11 线上修复)。
    "zmq",
    "tornado",
    "lancedb",
    "tantivy",
    "sentence_transformers",
    "torch",
    "langchain_openai",
    "langchain_anthropic",
    "langchain_community",
    "langchain_deepseek",
    "langchain_qwq",
    # 去 LangGraph（0.4.6）后已不依赖；没重建的 venv 里还装着它们和传递依赖，排除以防被打进包。
    "langchain_core",
    "langchain_protocol",
    "langsmith",
    "langgraph",
    "langgraph_sdk",
]

# Modules FastAPI imports lazily (only when a Form/UploadFile route is hit),
# so PyInstaller's static analysis misses them. Force-include here.
HIDDEN_IMPORTS = [
    "python_multipart",
    "multipart",
]

# 连接器专属：飞书 SDK、websockets、微信媒体的 cryptography 都在函数里才 import，属于"打包后
# 才会报 ImportError、且只在用户真的接入 / 收发媒体时才触发"的类型。清单的唯一来源是自检模块：
# 打进去的与打完后验的是同一份名单。
CONNECTOR_HIDDEN_IMPORTS = list(CONNECTOR_RUNTIME_MODULES)

# 形态：出包脚本用和运行时同一个变量 `STABLEDGE_FLAVOR` 告诉 build.py（`app.flavor`）。不设 = 团队版，
# 和运行时默认一致；Me 的出包脚本必须设成 `me`，否则团队版模块会被打进 Me 的二进制。
# 团队版路由按字符串 import（`app.api.team_routes`），静态分析看不到：团队形态显式加隐式导入，打完再自检。


def team_hidden_imports() -> tuple[str, ...]:
    """团队形态要显式打进 sidecar 的模块；me 形态为空（也不 import 登记点，导出树里它是替身）。"""
    if is_me_build():
        return ()
    from app.api.team_routes import team_runtime_modules

    return team_runtime_modules()


def ensure_venv():
    """Create build_venv and install deps; reinstall whenever the requirements change.

    The stamp exists because "pip exists, so we're done" silently produced binaries built
    against a stale dependency set: a newly added runtime dependency would only fail in the
    packaged app, at the moment a user tried the feature that needs it.
    """
    pip_exe = get_venv_pip()
    stamp = VENV_DIR / ".requirements-hash"
    wanted = hashlib.sha256(REQ_FILE.read_bytes()).hexdigest()

    if not pip_exe.exists():
        print("Creating clean build venv …")
        subprocess.run([sys.executable, "-m", "venv", str(VENV_DIR)], check=True)
    elif stamp.exists() and stamp.read_text(encoding="utf-8").strip() == wanted:
        return
    else:
        print("Build requirements changed; reinstalling …")

    print("Installing build dependencies …")
    subprocess.run(
        [str(pip_exe), "install", "--no-cache-dir", "-r", str(REQ_FILE)],
        check=True,
    )
    stamp.write_text(wanted, encoding="utf-8")


def sign_venv_binaries() -> None:
    """给 build venv 里没签名的 .pyd / .dll 补签：智能应用控制对 onefile 解出的每个 PE 验签。

    必须在 ensure_venv() 之后：requirements 变了会重装依赖，重装出来的文件没有签名。
    签名模式没开（凭据不齐或 STABLEDGE_RELEASE_SIGNED=0）时脚本自己跳过，dev 构建照旧不签。
    """
    if os.name != "nt":
        return
    site_packages = VENV_DIR / "Lib" / "site-packages"
    subprocess.run(
        ["node", str(SIGN_BUNDLED_PE_SCRIPT), str(site_packages)],
        check=True,
    )


def get_venv_pip() -> Path:
    return VENV_DIR / ("Scripts" if os.name == "nt" else "bin") / ("pip.exe" if os.name == "nt" else "pip")


def get_venv_python() -> str:
    if os.name == "nt":
        return str(VENV_DIR / "Scripts" / "python.exe")
    return str(VENV_DIR / "bin" / "python")


def sidecar_command(
    venv_python: str,
    output_name: str,
    skills_staging: Path,
    extras: build_extras.Extras,
    *,
    team_modules: tuple[str, ...] = (),
) -> list[str]:
    cmd = [
        venv_python,
        "-m",
        "PyInstaller",
        *ONEFILE_FLAGS,
        "--name",
        output_name,
        "--distpath",
        "../src-tauri/binaries",
        "--add-data",
        f"{skills_staging}{os.pathsep}app/skills/builtin",
    ]
    for mod in EXCLUDES:
        cmd += ["--exclude-module", mod]
    for mod in (*HIDDEN_IMPORTS, *team_modules):
        cmd += ["--hidden-import", mod]
    cmd += build_extras.collect_args(extras)
    cmd.append("app/main.py")
    return cmd


def build_sidecar(venv_python: str, target: str, extras: build_extras.Extras) -> None:
    output_name = f"agent-sidecar-{target}"

    # 先把内置 skill 拷成一份干净的暂存目录再交给 PyInstaller：`--add-data` 只能整目录
    # 收编，没有排除项，所以过滤必须发生在它看到目录之前。暂存目录活到构建结束。
    with tempfile.TemporaryDirectory(prefix="stabledge-skills-") as staging_root:
        skills_staging = Path(staging_root) / "builtin"
        shutil.copytree(
            BUILTIN_SKILLS_DIR,
            skills_staging,
            ignore=shutil.ignore_patterns(*SKILL_BUNDLE_EXCLUDES),
        )
        if platform.system() == "Darwin":
            # macOS 专属（保护清单 §52）：内置 stabledge 手册里的 Windows 专属说明改写成 mac 版。
            changed = apply_macos_overlay(skills_staging)
            print(f"macOS skill overlay: {len(changed)} files rewritten")
        print(f"Bundling {sum(1 for _ in skills_staging.rglob('*') if _.is_file())} skill files")

        team_modules = team_hidden_imports()
        cmd = sidecar_command(venv_python, output_name, skills_staging, extras, team_modules=team_modules)
        if platform.system() == "Darwin":
            # 入口脚本必须在最后：兼容版参数插在它前面。
            cmd[-1:-1] = macos12_pdfium_compat_args(Path(staging_root) / "pdfium-compat", venv_python, target)
        print(f"Building sidecar: {output_name} ({'me' if is_me_build() else 'team'} flavor)")
        subprocess.run(cmd, check=True)

    if team_modules:
        from app.api.team_routes import TEAM_SELF_CHECK_FLAG

        run_self_check(output_name, TEAM_SELF_CHECK_FLAG, "Sidecar team routes")
    print(f"Output: src-tauri/binaries/{output_name}")


def macos12_pdfium_compat_args(staging: Path, venv_python: str, target: str) -> list[str]:
    """macOS 专属（保护清单 §40）：把 macOS 12 兼容版 pypdfium2 额外收进 sidecar。

    主版本仍由 hook 收进 PYZ，macOS 13+ 行为不变；兼容版只在 macOS 12 上由
    `app.tools.pdfium_compat` 接管导入。PyInstaller 不能交叉打包，按 sidecar 的目标（即本机）架构取 wheel。
    """
    arch = target.split("-", 1)[0]
    try:
        args = stage_for_pyinstaller(staging, arch, venv_python)
    except CompatBuildError as e:
        raise SystemExit(f"macOS 12 兼容版 pypdfium2 准备失败：{e}") from e
    print(f"Bundling macOS 12 compat pypdfium2 ({arch})")
    return args


def build_connector(venv_python: str, target: str) -> None:
    """Build the channel connector as its own binary.

    It stays separate from the agent sidecar on purpose: the connector is the only
    process that talks to third-party channel APIs, so keeping it a distinct
    executable is what lets the Host start, stop and kill it without touching the
    agent runtime. It also needs almost none of the sidecar's dependency surface.
    """
    output_name = f"channel-connector-{target}"
    cmd = [
        venv_python,
        "-m",
        "PyInstaller",
        *ONEFILE_FLAGS,
        "--name",
        output_name,
        "--distpath",
        "../src-tauri/binaries",
    ]
    for mod in EXCLUDES:
        cmd += ["--exclude-module", mod]
    for mod in CONNECTOR_HIDDEN_IMPORTS:
        cmd += ["--hidden-import", mod]
    cmd.append("connector_app/main.py")

    print(f"Building connector: {output_name}")
    subprocess.run(cmd, check=True)
    verify_connector(output_name)
    print(f"Output: src-tauri/binaries/{output_name}")


def verify_connector(output_name: str) -> None:
    """对刚打出来的二进制跑 ``--self-check``，失败就让构建失败。

    必须在这里红：漏打一个延迟导入的包时，连接器照样启动、照样 healthy，只有用户收到第一张图时
    才会发现。
    """
    run_self_check(output_name, CONNECTOR_SELF_CHECK_FLAG, "Connector")


def run_self_check(output_name: str, flag: str, label: str) -> None:
    """用冻结产物自己跑一遍自检：退出码 0 且最后一行是 ``{"ok": true}`` 才算过。"""
    suffix = ".exe" if os.name == "nt" else ""
    binary = Path(__file__).parent.parent / "src-tauri" / "binaries" / f"{output_name}{suffix}"
    result = subprocess.run(
        [str(binary), flag],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=CONNECTOR_SELF_CHECK_TIMEOUT_SECONDS,
    )
    # 退出码之外还要一条明确的 {"ok": true}：不认识该参数的二进制会读到 stdin EOF 后以 0 退出。
    if result.returncode != 0 or not _self_check_passed(result.stdout):
        print(result.stdout.strip() or result.stderr.strip(), file=sys.stderr)
        raise SystemExit(f"{label} self-check failed: {binary.name}")
    print(f"{label} self-check OK: {result.stdout.strip()}")


def _self_check_passed(stdout: str) -> bool:
    lines = stdout.strip().splitlines()
    try:
        report = json.loads(lines[-1]) if lines else None
    except json.JSONDecodeError:
        return False
    return isinstance(report, dict) and report.get("ok") is True


def main():
    target = {
        "Windows": "x86_64-pc-windows-msvc",
        "Darwin": "aarch64-apple-darwin" if platform.machine() == "arm64" else "x86_64-apple-darwin",
        "Linux": "x86_64-unknown-linux-gnu",
    }.get(platform.system(), "unknown")

    # `--only sidecar|connector`：两个产物都在 `externalBin` 里，缺任一 `cargo build`
    # 就直接失败，所以改动只涉及一侧时要能单独重打，而不必再等另一侧几分钟。
    only = None
    if "--only" in sys.argv:
        only = sys.argv[sys.argv.index("--only") + 1]

    extras = build_extras.from_env(os.environ)
    ensure_venv()
    # 签名之前装：额外组件里的 .pyd / .dll 也要补签。
    build_extras.apply(extras, VENV_DIR, get_venv_pip(), ensure_venv, REQ_FILE)
    sign_venv_binaries()
    venv_python = get_venv_python()

    if only in (None, "sidecar"):
        build_sidecar(venv_python, target, extras)
    if only in (None, "connector"):
        build_connector(venv_python, target)


if __name__ == "__main__":
    main()
