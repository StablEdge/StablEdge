"""plugin_worker 失败时交给模型与日志的错误摘要：只留错误码、类别和脱敏限长的简短说明。

插件 Worker 的错误文本（JSON-RPC ``message`` / ``data``、stderr 尾部）完全由插件控制，可能带
token、cookie、Authorization 头、本机路径、邮箱、手机号。凭据形状复用 ``app.logging_redaction``，
这里只补它不覆盖的 JWT、cookie / Authorization 头、手机号与高熵串。
"""

from __future__ import annotations

import json
import math
import re
from collections import Counter
from dataclasses import asdict, dataclass

import httpx

from app.logging_redaction import redact_paths, redact_sensitive
from app.tools.plugin_worker_constants import (
    CATEGORY_HOST_ERROR,
    CATEGORY_PLUGIN_ERROR,
    CATEGORY_TRANSPORT,
    ERROR_DETAIL_SEPARATOR,
    GATEWAY_CODE_FIELD,
    GATEWAY_ERROR_FIELD,
    HIGH_ENTROPY_MIN_BITS_PER_CHAR,
    HIGH_ENTROPY_MIN_LENGTH,
    HTTP_STATUS_CATEGORIES,
    PLUGIN_WORKER_INVOKE_FAILED,
    PLUGIN_WORKER_REMOTE_ERROR,
    REDACTED_COOKIE,
    REDACTED_JWT,
    REDACTED_PHONE,
    REDACTED_SECRET,
    REDACTED_TOKEN,
    WORKER_ERROR_MESSAGE_PREFIX,
    WORKER_ERROR_SCAN_MAX_CHARS,
    WORKER_ERROR_SUMMARY_MAX_CHARS,
    WORKER_ERROR_TRUNCATED_SUFFIX,
)

_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*")
_COOKIE_HEADER_RE = re.compile(r"(?i)\b((?:set-)?cookie)\b(\s*[:=]\s*)[^\r\n\"']+")
_AUTH_HEADER_RE = re.compile(r"(?i)\b((?:proxy-)?authorization)\b(\s*[:=]\s*)[^\r\n\"',}]+")
_PHONE_RE = re.compile(r"(?<![\w+])(?:\+?86[- ]?)?1[3-9]\d{9}(?!\w)|(?<![\w+])\+\d{8,15}(?!\w)")
_CANDIDATE_RE = re.compile(rf"[A-Za-z0-9+/=_\-.~]{{{HIGH_ENTROPY_MIN_LENGTH},}}")
_ERROR_CODE_RE = re.compile(r"^[A-Z][A-Z0-9_]+$")
_WHITESPACE_RE = re.compile(r"\s+")


@dataclass(frozen=True)
class WorkerErrorSummary:
    """交给模型的结构化错误：``code`` 原样保留，``summary`` 已脱敏且限长。"""

    code: str
    category: str
    status: int | None
    rpc_code: int | None
    summary: str

    def to_tool_output(self) -> str:
        return WORKER_ERROR_MESSAGE_PREFIX + json.dumps(asdict(self), ensure_ascii=False)


def _shannon_bits_per_char(text: str) -> float:
    total = len(text)
    return -sum((n / total) * math.log2(n / total) for n in Counter(text).values())


def _redact_high_entropy(match: re.Match[str]) -> str:
    token = match.group(0)
    return REDACTED_SECRET if _shannon_bits_per_char(token) >= HIGH_ENTROPY_MIN_BITS_PER_CHAR else token


def redact_worker_text(raw: str) -> str:
    """脱敏插件错误文本：JWT、cookie / Authorization 头、凭据键值、邮箱、路径、手机号、高熵串。"""
    text = raw[:WORKER_ERROR_SCAN_MAX_CHARS]
    text = _JWT_RE.sub(REDACTED_JWT, text)
    text = _COOKIE_HEADER_RE.sub(rf"\1\2{REDACTED_COOKIE}", text)
    text = _AUTH_HEADER_RE.sub(rf"\1\2{REDACTED_TOKEN}", text)
    text = redact_paths(redact_sensitive(text))
    text = _PHONE_RE.sub(REDACTED_PHONE, text)
    return _CANDIDATE_RE.sub(_redact_high_entropy, text)


def summarize_worker_text(raw: str) -> str:
    """先脱敏、再压空白、最后限长：截断不会切出半截凭据。"""
    text = _WHITESPACE_RE.sub(" ", redact_worker_text(raw)).strip()
    if len(text) > WORKER_ERROR_SUMMARY_MAX_CHARS:
        text = text[:WORKER_ERROR_SUMMARY_MAX_CHARS] + WORKER_ERROR_TRUNCATED_SUFFIX
    return text


def _parse_rpc_code(value: str) -> int | None:
    try:
        return int(value)
    except ValueError:
        return None


def _gateway_error(response: httpx.Response) -> tuple[str, str]:
    """网关错误体是 ``{"error": "CODE:detail"}`` 或 ``{"error": msg, "code": CODE}``。"""
    try:
        body = response.json()
    except ValueError:
        return "", response.text
    if not isinstance(body, dict):
        return "", response.text
    return str(body.get(GATEWAY_CODE_FIELD) or ""), str(body.get(GATEWAY_ERROR_FIELD) or "")


def summarize_error_string(error: str, *, status: int | None, explicit_code: str = "") -> WorkerErrorSummary:
    """拆 ``CODE:detail``；远端错误再拆出 JSON-RPC 数字码，detail 只留脱敏摘要。"""
    head, sep, rest = error.partition(ERROR_DETAIL_SEPARATOR)
    rpc_code: int | None = None
    if head == PLUGIN_WORKER_REMOTE_ERROR and sep:
        rpc_head, rpc_sep, rpc_rest = rest.partition(ERROR_DETAIL_SEPARATOR)
        rpc_code = _parse_rpc_code(rpc_head)
        detail = rpc_rest if rpc_code is not None and rpc_sep else rest
        code = head
    elif _ERROR_CODE_RE.fullmatch(head.strip()):
        code, detail = head.strip(), rest
    else:
        code, detail = "", error
    code = explicit_code or code or PLUGIN_WORKER_INVOKE_FAILED
    if code == PLUGIN_WORKER_REMOTE_ERROR:
        category = CATEGORY_PLUGIN_ERROR
    else:
        category = HTTP_STATUS_CATEGORIES.get(status or 0, CATEGORY_HOST_ERROR)
    return WorkerErrorSummary(code, category, status, rpc_code, summarize_worker_text(detail))


def summarize_worker_exception(exc: BaseException) -> WorkerErrorSummary:
    """把调用异常收敛成结构化摘要；不含网关响应原文。"""
    if isinstance(exc, httpx.HTTPStatusError):
        explicit_code, error = _gateway_error(exc.response)
        return summarize_error_string(error, status=exc.response.status_code, explicit_code=explicit_code)
    return WorkerErrorSummary(
        PLUGIN_WORKER_INVOKE_FAILED,
        CATEGORY_TRANSPORT,
        None,
        None,
        summarize_worker_text(f"{type(exc).__name__}: {exc}"),
    )
