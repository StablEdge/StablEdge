"""模型请求记录的开关与落盘目录。

环境变量 `STABLEDGE_CAPTURE_LLM_PAYLOAD` 保留给开发期启动即开；设置页「高级与诊断 › 诊断」里的按钮
在运行期打开或关闭，只在本进程内有效，重启后回到关闭，避免长期把对话原文写到磁盘。
"""

from __future__ import annotations

import os
import threading
from pathlib import Path

CAPTURE_ENV = "STABLEDGE_CAPTURE_LLM_PAYLOAD"
CAPTURE_DIR_ENV = "STABLEDGE_CAPTURE_LLM_PAYLOAD_DIR"
LOG_DIR_ENV = "STABLEDGE_LOG_DIR"
CAPTURE_SUBDIR = "llm-captures"
#: 未拿到宿主日志目录时（单独跑 sidecar 的开发场景）沿用旧位置。
DEV_FALLBACK_DIR = "docs/llm-captures"

_lock = threading.Lock()
_runtime_enabled = False


def env_forced() -> bool:
    return bool(os.environ.get(CAPTURE_ENV))


def capture_enabled() -> bool:
    return env_forced() or _runtime_enabled


def set_capture_enabled(enabled: bool) -> bool:
    """运行期开关；环境变量强制打开时关不掉，返回生效后的状态。"""
    global _runtime_enabled
    with _lock:
        _runtime_enabled = enabled
    return capture_enabled()


def capture_dir() -> Path:
    explicit = os.environ.get(CAPTURE_DIR_ENV)
    if explicit:
        return Path(explicit)
    log_dir = os.environ.get(LOG_DIR_ENV)
    return Path(log_dir) / CAPTURE_SUBDIR if log_dir else Path(DEV_FALLBACK_DIR)
