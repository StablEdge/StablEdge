"""P5 sidecar file logging setup.

The host owns the log directory and passes it through ``STABLEDGE_LOG_DIR``.
The sidecar does not derive user paths on its own.
"""

from __future__ import annotations

import logging
import os
from logging.handlers import RotatingFileHandler
from pathlib import Path

from app.logging_constants import (
    LOG_BACKUP_COUNT,
    LOG_DIR_ENV,
    LOG_FILE_ENCODING,
    LOG_FILE_NAME,
    LOG_MAX_BYTES,
    SIDECAR_FILE_LOG_FORMAT,
)
from app.logging_redaction import redact_sensitive


class ObservabilityFormatter(logging.Formatter):
    """Formatter with stable optional ``code/message/tier`` fields.

    **P5 评审深修**：``diagnostic_message`` 是结构化日志的人类可读字段，调用方
    通常通过 ``extra={"diagnostic_message": "..."}`` 传入。``logging_redaction``
    安装的 record factory / filter 只改 ``record.msg`` / ``record.args``，不会
    清洗任意自定义 ``extra`` 字段。如果调用方误把 ``Bearer xxx`` 之类敏感串塞
    进 ``diagnostic_message``，落盘日志会原样泄漏。

    解法：formatter 在最终格式化前对 ``diagnostic_message`` / ``code`` 显式再
    跑一次 ``redact_sensitive``。``code`` 字段按设计应是 ``UPPER_SNAKE_CASE``
    标识，但宽松防御一下也无副作用——redaction 在常规标识符上是恒等的。
    """

    def format(self, record: logging.LogRecord) -> str:
        if not hasattr(record, "code"):
            record.code = ""
        else:
            record.code = redact_sensitive(record.code)
        if not hasattr(record, "tier"):
            record.tier = record.levelname.lower()
        if not hasattr(record, "diagnostic_message"):
            record.diagnostic_message = record.getMessage()
        record.diagnostic_message = redact_sensitive(record.diagnostic_message)
        return super().format(record)


class WindowsSafeRotatingFileHandler(RotatingFileHandler):
    """Windows dev 实测修复:rollover 的 ``os.rename`` 在文件被其它句柄持有时
    抛 ``PermissionError [WinError 32]``,日志滚动从此失败、文件无限膨胀或
    handleError 噪声刷屏。两类持有方:

    1. 同进程双 handler——root(``configure_sidecar_file_logging``)与 uvicorn
       dictConfig 各开一个 ``RotatingFileHandler`` 指向同一文件(本切片另以
       单例工厂消除,见 ``_get_shared_file_handler``);
    2. dev 热重载/旧 sidecar 进程残留时的跨进程持有。

    回退策略:滚动失败时放弃归档,直接截断当前文件重开——体积上限仍被守住,
    日志子系统绝不向业务链路抛错。生产/正常路径行为与父类完全一致。
    """

    def doRollover(self) -> None:  # noqa: N802 - logging API 命名
        try:
            super().doRollover()
        except OSError:
            if self.stream:
                self.stream.close()
                self.stream = None  # type: ignore[assignment]
            try:
                # 截断当前文件:守住 LOG_MAX_BYTES 体积预算。
                with open(self.baseFilename, "w", encoding=self.encoding or LOG_FILE_ENCODING):
                    pass
            except OSError:
                pass
            if not self.delay:
                self.stream = self._open()


# 同一 sidecar 进程内全部落盘日志共用一个 handler 实例(按路径单例):
# root logger 与 uvicorn dictConfig 各自创建 handler 会让同一文件被双句柄
# 持有,Windows 下任何一方 rollover 都必然失败。
_shared_file_handler: WindowsSafeRotatingFileHandler | None = None
_shared_handler_path: str = ""


def _get_shared_file_handler(log_path: Path) -> WindowsSafeRotatingFileHandler:
    global _shared_file_handler, _shared_handler_path
    if _shared_file_handler is not None and _shared_handler_path == str(log_path):
        return _shared_file_handler
    handler = WindowsSafeRotatingFileHandler(
        log_path,
        maxBytes=LOG_MAX_BYTES,
        backupCount=LOG_BACKUP_COUNT,
        encoding=LOG_FILE_ENCODING,
    )
    handler.setFormatter(ObservabilityFormatter(SIDECAR_FILE_LOG_FORMAT))
    _shared_file_handler = handler
    _shared_handler_path = str(log_path)
    return handler


def reset_shared_file_handler_for_test() -> None:
    """仅测试用:释放路径单例,避免用例间共享已关闭的 handler。"""
    global _shared_file_handler, _shared_handler_path
    if _shared_file_handler is not None:
        _shared_file_handler.close()
    _shared_file_handler = None
    _shared_handler_path = ""


def _resolve_log_path() -> Path | None:
    log_dir = os.environ.get(LOG_DIR_ENV)
    if not log_dir:
        return None
    path = Path(log_dir)
    path.mkdir(parents=True, exist_ok=True)
    return path / LOG_FILE_NAME


def configure_sidecar_file_logging() -> Path | None:
    log_path = _resolve_log_path()
    if log_path is None:
        return None

    handler = _get_shared_file_handler(log_path)

    root = logging.getLogger()
    if handler not in root.handlers:
        root.addHandler(handler)
    root.setLevel(logging.INFO)
    return log_path
