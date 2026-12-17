"""Small log redaction helpers for P2-5.

The filter is intentionally conservative: it redacts common credential shapes
from already-formatted log messages and clears ``record.args`` so downstream
handlers cannot re-expand sensitive values.
"""

from __future__ import annotations

import hashlib
import logging
import re
from typing import Any

from app.logging_constants import (
    PLATFORM_TOKEN_BODY_PATTERN,
    PLATFORM_TOKEN_PREFIXES,
    ROOT_LOGGER_NAME,
    SIDECAR_LEGACY_API_LOGGER_NAME,
    UVICORN_ACCESS_LOGGER_NAME,
    UVICORN_ERROR_LOGGER_NAME,
    UVICORN_LOGGER_NAME,
)

REDACTED = "[REDACTED]"
EMAIL_REDACTED = "[EMAIL_REDACTED]"
SENSITIVE_KEY_PATTERN = r"access(?:[_-]?token|Token)|refresh(?:[_-]?token|Token)|id(?:[_-]?token|Token)|api(?:[_-]?key|Key)|backend(?:[_-]?token|Token)|auth(?:[_-]?token|Token)|token|secret|password|key"

_PLATFORM_TOKEN_RE = re.compile(
    rf"\b(?:{'|'.join(re.escape(p) for p in PLATFORM_TOKEN_PREFIXES)}){PLATFORM_TOKEN_BODY_PATTERN}"
)
_RAW_API_KEY_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b", re.IGNORECASE)
_BEARER_RE = re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{8,}", re.IGNORECASE)
_QUERY_RE = re.compile(
    rf"([?&](?:{SENSITIVE_KEY_PATTERN}|authorization)=)[^&\s]+",
    re.IGNORECASE,
)
_KEY_VALUE_RE = re.compile(
    rf"\b({SENSITIVE_KEY_PATTERN})\b\s*[:=]\s*[\"']?[^\s\"',}}&]+",
    re.IGNORECASE,
)
_EMAIL_RE = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
_FACTORY_INSTALLED = False

REDACTED_PATH = "[REDACTED_PATH]"
# UNC 先于盘符：`\\?\C:\...` 整段算一条路径。主机名与共享名都不允许含反斜杠，
# JSON 文本里的 `\\n\\t` 转义因此不会被当成 `\\host\share`。
_UNC_PATH_RE = re.compile(r"(?<![\w\\])\\\\[^\s\\\"'/]+\\[^\s\\\"'/]+(?:\\[^\s\"']*)?")
_WINDOWS_PATH_RE = re.compile(r"(?i)\b[a-z]:\\[^\s\"']+")
_POSIX_PATH_RE = re.compile(r"(?<![\w:])/(?:[^/\s]+/)+[^/\s\"']+")

LOG_DIGEST_PREFIX = "sha256:"
LOG_DIGEST_HEX_CHARS = 12


def redact_credentials(value: Any) -> str:
    """只遮凭据（平台令牌、sk- key、Bearer、查询串与 key=value 里的 token/key），不动邮箱。

    插件工具结果要原样交给模型（联系人邮箱是业务数据），运行时与落库共用这一份；
    日志等其他出口仍用 ``redact_sensitive``。
    """

    text = str(value)
    text = _PLATFORM_TOKEN_RE.sub(REDACTED, text)
    text = _RAW_API_KEY_RE.sub(REDACTED, text)
    text = _BEARER_RE.sub(f"Bearer {REDACTED}", text)
    text = _QUERY_RE.sub(rf"\1{REDACTED}", text)
    return _KEY_VALUE_RE.sub(lambda m: f"{m.group(1)}={REDACTED}", text)


def redact_sensitive(value: Any) -> str:
    """Return a redacted string representation suitable for logs."""

    return _EMAIL_RE.sub(EMAIL_REDACTED, redact_credentials(value))


def redact_paths(value: Any) -> str:
    """把文本里的本机路径（UNC、盘符、至少两级的 POSIX 路径）换成 ``[REDACTED_PATH]``。

    路径里有用户名与项目名，日志只保留占位；需要关联同一路径时另记 ``log_digest``。
    带空格的路径只替换到第一个空格为止。
    """

    text = str(value)
    text = _UNC_PATH_RE.sub(REDACTED_PATH, text)
    text = _WINDOWS_PATH_RE.sub(REDACTED_PATH, text)
    return _POSIX_PATH_RE.sub(REDACTED_PATH, text)


def log_digest(text: str) -> str:
    """日志关联用的不可逆短摘要；同一输入始终得到同一串。"""

    return f"{LOG_DIGEST_PREFIX}{hashlib.sha256(text.encode('utf-8')).hexdigest()[:LOG_DIGEST_HEX_CHARS]}"


def _should_skip_redaction(record: logging.LogRecord) -> bool:
    """``uvicorn.access`` 记录必须原样放行。

    它的 ``msg`` 是 ``'%s - "%s %s HTTP/%s" %d'``、``args`` 是
    ``(client, method, path, http_version, status)`` 5 元组,最终行由 uvicorn
    ``AccessFormatter.formatMessage`` 从 args 重建。一旦 redaction 把 ``args``
    清空,formatter 解包就抛 ``ValueError: not enough values to unpack``——也就
    是刷屏的根因。0.4.7 起 sidecar 不再跑 uvicorn,这条只为进程内测试或 dev 工具里
    仍可能出现的 access 记录兜底。
    """

    return record.name == UVICORN_ACCESS_LOGGER_NAME


class RedactingFilter(logging.Filter):
    """Filter that redacts the formatted message in-place."""

    def filter(self, record: logging.LogRecord) -> bool:
        if _should_skip_redaction(record):
            return True
        record.msg = redact_sensitive(record.getMessage())
        record.args = ()
        return True


def install_logging_redaction() -> None:
    """Install the redaction filter on root and common uvicorn loggers."""

    global _FACTORY_INSTALLED
    if not _FACTORY_INSTALLED:
        old_factory = logging.getLogRecordFactory()

        def redacting_factory(*args: Any, **kwargs: Any) -> logging.LogRecord:
            record = old_factory(*args, **kwargs)
            if _should_skip_redaction(record):
                return record
            record.msg = redact_sensitive(record.getMessage())
            record.args = ()
            return record

        logging.setLogRecordFactory(redacting_factory)
        _FACTORY_INSTALLED = True

    redacting_filter = RedactingFilter()
    for name in (
        ROOT_LOGGER_NAME,
        UVICORN_LOGGER_NAME,
        UVICORN_ERROR_LOGGER_NAME,
        UVICORN_ACCESS_LOGGER_NAME,
        SIDECAR_LEGACY_API_LOGGER_NAME,
    ):
        logger = logging.getLogger(name)
        if not any(isinstance(f, RedactingFilter) for f in logger.filters):
            logger.addFilter(redacting_filter)


def _self_test() -> None:
    samples = [
        "Authorization: Bearer abc.def.ghi?access_token=secret",
        "api_key=sk-live-123 refresh_token:rt-456",
        "raw key sk-1234567890abcdefghijklmnop",
        "login failed for alice@example.com",
    ]
    out = "\n".join(redact_sensitive(s) for s in samples)
    assert "abc.def.ghi" not in out
    assert "secret" not in out
    assert "sk-live-123" not in out
    assert "sk-1234567890abcdefghijklmnop" not in out
    assert "rt-456" not in out
    assert "alice@example.com" not in out
    assert "Bearer [REDACTED]" in out
    assert "api_key=[REDACTED]" in out
    assert "[EMAIL_REDACTED]" in out


if __name__ == "__main__":
    _self_test()
