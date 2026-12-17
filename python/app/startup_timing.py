"""Sidecar 启动分阶段计时埋点（`项目优化需求.md` 第一项 / `稳定性优化方案.md` ③）。

**只做观测，不改启动行为**：记录各启动阶段相对"进程内 Python 起点"的累计
耗时（毫秒）到结构化日志（经 `logging_config` 落 `sidecar.log`）。配合宿主
`src-tauri/src/sidecar/manager.rs` 的 spawn / hello / ready 三里程碑日志，可在
终端机器回传日志目录后还原启动时间线：

    宿主 spawn (T0)
      └─(自解压 + 解释器初始化, 由 T0→首条阶段日志的 wall-clock 差覆盖)
    PHASE_PROCESS_START   (T1, 本模块基线≈Python 用户代码起点)
      └─(重 import: app.api.* + _mount_domain 拉起 langchain/kb/video)
    PHASE_IMPORTS_DONE    (T2)
    PHASE_HELLO_SENT      (T3, 管道 hello 已发；实际发生在 T1 之前，只是在这里记)
    PHASE_APP_READY       (T4, lifespan 就绪，随后管道发 ready)

为什么基线放在"本模块被 import 时"：`main.py` 在最顶端 import 本模块，故
`_BASELINE` ≈ Python 用户代码起点。onefile 自解压与解释器初始化发生在更早、
Python 还没跑起来的阶段，无法从进程内测量——那段由宿主侧 spawn→首条阶段
日志的同机 wall-clock 差量化（见 manager.rs）。
"""

from __future__ import annotations

import logging
import time

# 结构化日志 code：与 `logging_config.ObservabilityFormatter` 的 `code` 字段
# 对齐。日志按此 code grep 即可抽出完整启动时间线。
STARTUP_PHASE_CODE = "STARTUP_PHASE"

# 阶段标识——零魔法值：所有打点位置只引用这些常量，不内联字面量。
PHASE_PROCESS_START = "process_start"
PHASE_IMPORTS_DONE = "imports_done"
PHASE_HELLO_SENT = "hello_sent"
PHASE_APP_READY = "app_ready"

# importtime 深挖工具开关环境变量名（与宿主 manager.rs 的同名常量**值必须一致**，
# 跨进程契约单一来源；见 `docs/工程化强制性要求.md` §5.2）。
IMPORTTIME_ENV = "STABLEDGE_IMPORTTIME"
# importtime 报告落盘文件名（位于 `STABLEDGE_LOG_DIR` 下，与其它日志一并回传）。
IMPORTTIME_REPORT_NAME = "importtime.log"

# 进程内单调基线：本模块首次被 import 的时刻。
_BASELINE = time.perf_counter()

_logger = logging.getLogger("sidecar.startup")


def elapsed_ms() -> float:
    """返回自进程内 Python 起点（本模块 import 时刻）以来的毫秒数。"""
    return (time.perf_counter() - _BASELINE) * 1000.0


def mark(phase: str) -> None:
    """记录 *phase* 相对进程起点的累计耗时（毫秒）到结构化日志。

    仅写 logger（落 `sidecar.log` / stderr），**不写 stdout**（入口模式下 stdout 原 fd 已被管道接管）。
    """
    _logger.info(
        "startup phase reached",
        extra={
            "code": STARTUP_PHASE_CODE,
            "tier": "info",
            "diagnostic_message": f"phase={phase} elapsed_ms={elapsed_ms():.1f}",
        },
    )
