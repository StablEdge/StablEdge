from __future__ import annotations

import logging
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.logging_config import (
    LOG_FILE_NAME,
    WindowsSafeRotatingFileHandler,
    _get_shared_file_handler,
    configure_sidecar_file_logging,
    reset_shared_file_handler_for_test,
)
from app.logging_redaction import install_logging_redaction


class SidecarLoggingConfigTests(unittest.TestCase):
    def test_file_logging_uses_host_supplied_dir_and_redacts(self) -> None:
        install_logging_redaction()
        with tempfile.TemporaryDirectory() as td:
            root = logging.getLogger()
            before_handlers = set(root.handlers)
            old = os.environ.get("STABLEDGE_LOG_DIR")
            os.environ["STABLEDGE_LOG_DIR"] = td
            try:
                path = configure_sidecar_file_logging()
                logging.info(
                    "token=secret-value alice@example.com",
                    extra={
                        "code": "TEST_LOG",
                        "tier": "info",
                        "diagnostic_message": "message=ok",
                    },
                )
                for handler in logging.getLogger().handlers:
                    handler.flush()
                self.assertIsNotNone(path)
                self.assertEqual(path.name, LOG_FILE_NAME)
                body = path.read_text(encoding="utf-8")
            finally:
                for handler in list(root.handlers):
                    if handler not in before_handlers:
                        root.removeHandler(handler)
                        handler.close()
                if old is None:
                    os.environ.pop("STABLEDGE_LOG_DIR", None)
                else:
                    os.environ["STABLEDGE_LOG_DIR"] = old

        self.assertIn("code=TEST_LOG", body)
        self.assertIn("tier=info", body)
        self.assertNotIn("secret-value", body)
        self.assertNotIn("alice@example.com", body)

    def test_diagnostic_message_extra_is_redacted(self) -> None:
        """**P5 评审深修**：调用方通过 ``extra={"diagnostic_message": ...}``
        传入的人类可读消息也必须经过 ``redact_sensitive`` 才能落盘——它走的是
        formatter 的格式化路径，``logging_redaction`` 的 record-factory 只盖
        ``record.msg``，覆盖不到自定义 extra 字段。"""

        install_logging_redaction()
        with tempfile.TemporaryDirectory() as td:
            root = logging.getLogger()
            before_handlers = set(root.handlers)
            old = os.environ.get("STABLEDGE_LOG_DIR")
            os.environ["STABLEDGE_LOG_DIR"] = td
            try:
                path = configure_sidecar_file_logging()
                logging.info(
                    "harmless top-level msg",
                    extra={
                        "code": "TEST_DIAG",
                        "tier": "info",
                        "diagnostic_message": (
                            "Authorization: Bearer abc.def.ghi-secret api_key=sk-1234567890abcdefghijkl"
                        ),
                    },
                )
                for handler in logging.getLogger().handlers:
                    handler.flush()
                self.assertIsNotNone(path)
                body = path.read_text(encoding="utf-8")
            finally:
                for handler in list(root.handlers):
                    if handler not in before_handlers:
                        root.removeHandler(handler)
                        handler.close()
                if old is None:
                    os.environ.pop("STABLEDGE_LOG_DIR", None)
                else:
                    os.environ["STABLEDGE_LOG_DIR"] = old

        self.assertNotIn("abc.def.ghi-secret", body)
        self.assertNotIn("sk-1234567890abcdefghijkl", body)
        self.assertIn("[REDACTED]", body)


class WindowsSafeRolloverTests(unittest.TestCase):
    """Windows dev 实测修复回归：rollover 的 rename 被其它句柄阻塞时，handler
    必须回退为"截断当前文件重开"而不是抛错/无限膨胀（P2）。"""

    def setUp(self) -> None:
        reset_shared_file_handler_for_test()

    def tearDown(self) -> None:
        reset_shared_file_handler_for_test()

    def test_rollover_rename_failure_truncates_instead_of_raising(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            log_path = Path(td) / LOG_FILE_NAME
            handler = WindowsSafeRotatingFileHandler(log_path, maxBytes=64, backupCount=1, encoding="utf-8")
            handler.setFormatter(logging.Formatter("%(message)s"))
            try:
                record = logging.LogRecord("test", logging.INFO, __file__, 1, "x" * 128, None, None)
                handler.emit(record)
                # 模拟 Windows 句柄占用：rename/replace 一律 PermissionError。
                with (
                    patch("logging.handlers.os.rename", side_effect=PermissionError),
                    patch("logging.handlers.os.replace", side_effect=PermissionError),
                ):
                    handler.emit(record)  # 触发 doRollover，不得抛出
                handler.flush()
                # 文件仍可写且被截断重开（体积上限被守住，不无限膨胀）。
                body = log_path.read_text(encoding="utf-8")
                self.assertLessEqual(len(body), 256)
            finally:
                handler.close()

    def test_normal_rollover_still_archives(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            log_path = Path(td) / LOG_FILE_NAME
            handler = WindowsSafeRotatingFileHandler(log_path, maxBytes=64, backupCount=1, encoding="utf-8")
            handler.setFormatter(logging.Formatter("%(message)s"))
            try:
                record = logging.LogRecord("test", logging.INFO, __file__, 1, "y" * 128, None, None)
                handler.emit(record)
                handler.emit(record)
                handler.flush()
                self.assertTrue((Path(td) / f"{LOG_FILE_NAME}.1").exists())
            finally:
                handler.close()


class SharedFileHandlerTests(unittest.TestCase):
    """同一文件只开一个 handler 实例：同一文件双句柄是 Windows rollover 失败的同进程根因（P2）。"""

    def setUp(self) -> None:
        reset_shared_file_handler_for_test()

    def tearDown(self) -> None:
        reset_shared_file_handler_for_test()

    def test_root_uses_the_process_wide_shared_handler(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = logging.getLogger()
            before_handlers = set(root.handlers)
            old = os.environ.get("STABLEDGE_LOG_DIR")
            os.environ["STABLEDGE_LOG_DIR"] = td
            try:
                configure_sidecar_file_logging()
                shared = _get_shared_file_handler(Path(td) / LOG_FILE_NAME)
                self.assertIn(shared, root.handlers)
            finally:
                for handler in list(root.handlers):
                    if handler not in before_handlers:
                        root.removeHandler(handler)
                # 在退出 TemporaryDirectory 前关闭单例句柄，否则 Windows 下
                # 临时目录删除会因文件被持有而失败。
                reset_shared_file_handler_for_test()
                if old is None:
                    os.environ.pop("STABLEDGE_LOG_DIR", None)
                else:
                    os.environ["STABLEDGE_LOG_DIR"] = old

    def test_configure_twice_does_not_duplicate_handler(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = logging.getLogger()
            before_handlers = set(root.handlers)
            old = os.environ.get("STABLEDGE_LOG_DIR")
            os.environ["STABLEDGE_LOG_DIR"] = td
            try:
                configure_sidecar_file_logging()
                configure_sidecar_file_logging()
                new_handlers = [h for h in root.handlers if h not in before_handlers]
                self.assertEqual(len(new_handlers), 1)
            finally:
                for handler in list(root.handlers):
                    if handler not in before_handlers:
                        root.removeHandler(handler)
                reset_shared_file_handler_for_test()
                if old is None:
                    os.environ.pop("STABLEDGE_LOG_DIR", None)
                else:
                    os.environ["STABLEDGE_LOG_DIR"] = old


if __name__ == "__main__":
    unittest.main()
