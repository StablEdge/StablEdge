"""开发 / 复现机用：用 `python -X importtime` 跑一次 sidecar 启动，定位重 import 元凶。

**非生产路径**：onefile 生产二进制无可控解释器，本脚本仅在能跑 Python 源码的
开发 / 复现机上使用（与 `docs/fix&optimize/稳定性优化方案.md` ③ 对齐）。它产出
per-module import 累计耗时报告，落盘到 `STABLEDGE_LOG_DIR/importtime.log`
（未设置该环境变量时落到当前目录），随后可人工按 cumulative 列排序定位
最贵的模块（如 langchain / lancedb / video 依赖），指导后续懒加载切片。

终端机器（onefile 生产）仍以宿主里程碑 + sidecar 四阶段埋点为准，本脚本不参与。

用法（在 `python/` 目录下）：
    python scripts/profile_importtime.py
    # 指定输出目录：
    STABLEDGE_LOG_DIR=/path/to/logs python scripts/profile_importtime.py
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

# 报告文件名——与 `app/startup_timing.py::IMPORTTIME_REPORT_NAME` 保持一致。
# 此处独立声明（不 import app 包），避免为了取常量反向触发重 import 干扰测量。
IMPORTTIME_REPORT_NAME = "importtime.log"

# sidecar 只能由宿主经 stdio 管道拉起，这里只 import `app.main`（模块级重 import 全在这一步）。
IMPORT_TARGET = "import app.main"
IMPORT_TIMEOUT_SECS = 120

# `-X importtime` 行的固定前缀，用于从混合 stderr 中过滤出纯 importtime 报告。
IMPORTTIME_LINE_MARKER = "import time:"


def _report_path() -> Path:
    log_dir = os.environ.get("STABLEDGE_LOG_DIR")
    base = Path(log_dir) if log_dir else Path.cwd()
    base.mkdir(parents=True, exist_ok=True)
    return base / IMPORTTIME_REPORT_NAME


def main() -> int:
    python_root = Path(__file__).resolve().parent.parent  # python/
    report = _report_path()

    cmd = [sys.executable, "-X", "importtime", "-c", IMPORT_TARGET]
    print(f"[profile_importtime] running: {' '.join(cmd)}")
    print(f"[profile_importtime] cwd={python_root}")
    print(f"[profile_importtime] report -> {report}")

    # stderr 直接重定向到报告文件，避免"只读 stdout、stderr 管道写满阻塞子进程"
    # 的死锁；importtime 输出走 stderr，全部落入该文件，稍后过滤。
    with open(report, "w", encoding="utf-8") as err_f:
        subprocess.run(cmd, cwd=str(python_root), stderr=err_f, check=False, timeout=IMPORT_TIMEOUT_SECS)

    # 过滤掉非 importtime 的 stderr（如 logging），只留纯报告。
    raw = report.read_text(encoding="utf-8", errors="replace").splitlines()
    importtime_lines = [ln for ln in raw if IMPORTTIME_LINE_MARKER in ln]
    report.write_text("\n".join(importtime_lines) + "\n", encoding="utf-8")

    print(f"[profile_importtime] wrote {len(importtime_lines)} importtime lines to {report}")
    print("[profile_importtime] tip: 按 cumulative（第二列, 微秒）排序定位最贵的 import")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
