import logging
import unittest

from uvicorn.logging import AccessFormatter

from app.logging_constants import UVICORN_ACCESS_LOGGER_NAME
from app.logging_redaction import RedactingFilter, install_logging_redaction, redact_sensitive

_ACCESS_FMT = '%(client_addr)s - "%(request_line)s" %(status_code)s'
_ACCESS_MSG = '%s - "%s %s HTTP/%s" %d'


def _make_access_record(args: tuple) -> logging.LogRecord:
    """构造一条经全局 record-factory 处理过的 uvicorn.access 记录。"""

    return logging.getLogger(UVICORN_ACCESS_LOGGER_NAME).makeRecord(
        UVICORN_ACCESS_LOGGER_NAME,
        logging.INFO,
        __file__,
        1,
        _ACCESS_MSG,
        args,
        None,
        func=None,
        extra=None,
    )


class LoggingRedactionTests(unittest.TestCase):
    def test_redacts_common_secret_shapes(self) -> None:
        out = redact_sensitive(
            "Authorization: Bearer abc.def.ghi?access_token=secret-token "
            "api_key=sk-live refresh_token:rt-123 "
            "raw=sk-1234567890abcdefghijklmnop alice@example.com"
        )

        self.assertNotIn("abc.def.ghi", out)
        self.assertNotIn("secret-token", out)
        self.assertNotIn("sk-live", out)
        self.assertNotIn("rt-123", out)
        self.assertNotIn("sk-1234567890abcdefghijklmnop", out)
        self.assertNotIn("alice@example.com", out)
        self.assertIn("Bearer [REDACTED]", out)
        self.assertIn("api_key=[REDACTED]", out)
        self.assertIn("[EMAIL_REDACTED]", out)

    def test_redacts_camel_case_secret_shapes(self) -> None:
        out = redact_sensitive("accessToken=at-123 refreshToken:rt-456 apiKey=sk-live backendToken=bt")

        self.assertNotIn("at-123", out)
        self.assertNotIn("rt-456", out)
        self.assertNotIn("sk-live", out)
        self.assertNotIn("bt", out)
        self.assertIn("accessToken=[REDACTED]", out)
        self.assertIn("refreshToken=[REDACTED]", out)
        self.assertIn("apiKey=[REDACTED]", out)
        self.assertIn("backendToken=[REDACTED]", out)

    def test_filter_redacts_formatted_record_and_clears_args(self) -> None:
        record = logging.LogRecord(
            name="test",
            level=logging.WARNING,
            pathname=__file__,
            lineno=1,
            msg="failed token=%s for %s",
            args=("secret-token", "alice@example.com"),
            exc_info=None,
        )

        RedactingFilter().filter(record)

        self.assertEqual(record.args, ())
        self.assertNotIn("secret-token", str(record.msg))
        self.assertNotIn("alice@example.com", str(record.msg))
        self.assertIn("token=[REDACTED]", str(record.msg))
        self.assertIn("[EMAIL_REDACTED]", str(record.msg))

    def test_install_redacts_records_from_child_loggers(self) -> None:
        install_logging_redaction()
        record = logging.getLogger("app.child").makeRecord(
            name="app.child",
            level=logging.WARNING,
            fn=__file__,
            lno=1,
            msg="api_key=%s",
            args=("sk-live",),
            exc_info=None,
            func=None,
            extra=None,
        )

        self.assertEqual(record.args, ())
        self.assertEqual(record.msg, "api_key=[REDACTED]")

    def test_factory_preserves_uvicorn_access_args(self) -> None:
        """uvicorn.access 记录必须**原样放行**:保留 5 元组 args、不预渲染 msg。

        清空 args 会让 uvicorn AccessFormatter 解包崩溃,正是日志刷屏的根因。
        """

        install_logging_redaction()
        args = ("127.0.0.1:51417", "GET", "/health", "1.1", 200)
        record = _make_access_record(args)

        self.assertEqual(record.args, args)
        self.assertEqual(record.msg, _ACCESS_MSG)

    def test_real_access_formatter_does_not_raise_after_factory(self) -> None:
        """回归:经 factory 处理的 access 记录喂给真正的 AccessFormatter 不抛
        ``ValueError: not enough values to unpack (expected 5, got 0)``。"""

        install_logging_redaction()
        args = ("127.0.0.1:51417", "GET", "/health", "1.1", 200)
        record = _make_access_record(args)

        line = AccessFormatter(_ACCESS_FMT).formatMessage(record)

        self.assertIn("GET /health HTTP/1.1", line)
        self.assertIn("200", line)


if __name__ == "__main__":
    unittest.main()
