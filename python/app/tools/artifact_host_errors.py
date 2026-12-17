"""artifact_report 的宿主错误解析与目录候选文案。

宿主 `/secure/agent-output/record` 失败时回 ``{code, message, retryable}``；网关前置
校验（SecurityError）回 ``{"error": {"type", "message"}}``。这里把两种信封和非 HTTP
异常都收敛成 ``HostError``，工具结果与日志各取所需：工具结果保留原文（路径是模型
自己传的），日志只拿脱敏后的文本。
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import httpx

from app.logging_redaction import redact_paths, redact_sensitive
from app.tools.artifact_constants import (
    ARTIFACT_CODE_RECORD_FAILED,
    ARTIFACT_DIR_CANDIDATE_LIMIT,
    ARTIFACT_DIR_CANDIDATE_SEPARATOR,
    ARTIFACT_HOST_MESSAGE_MAX_CHARS,
    ARTIFACT_MSG_DIR_CANDIDATES,
    ARTIFACT_MSG_DIR_CANDIDATES_TRUNCATED,
    ARTIFACT_MSG_DIR_LIST_FAILED,
    ARTIFACT_MSG_DIR_NO_CANDIDATES,
    ARTIFACT_TRUNCATION_MARK,
    HOST_ERROR_FIELD_CODE,
    HOST_ERROR_FIELD_ENTRIES,
    HOST_ERROR_FIELD_IS_DIR,
    HOST_ERROR_FIELD_MESSAGE,
    HOST_ERROR_FIELD_NESTED,
    HOST_ERROR_FIELD_PATH,
    HOST_ERROR_FIELD_RETRYABLE,
    HOST_ERROR_FIELD_TRUNCATED,
    HOST_ERROR_FIELD_TYPE,
)


@dataclass(frozen=True)
class HostError:
    code: str
    message: str
    retryable: bool
    status: int | None = None

    def log_message(self) -> str:
        return redact_sensitive(redact_paths(self.message))


def _truncate(text: str) -> str:
    text = " ".join(text.split())
    if len(text) <= ARTIFACT_HOST_MESSAGE_MAX_CHARS:
        return text
    return text[:ARTIFACT_HOST_MESSAGE_MAX_CHARS] + ARTIFACT_TRUNCATION_MARK


def _json_body(response: httpx.Response) -> Mapping[str, Any]:
    try:
        body = response.json()
    except ValueError:
        return {}
    return body if isinstance(body, Mapping) else {}


def _from_response(response: httpx.Response) -> HostError:
    body = _json_body(response)
    nested = body.get(HOST_ERROR_FIELD_NESTED)
    envelope: Mapping[str, Any] = nested if isinstance(nested, Mapping) else body
    code = envelope.get(HOST_ERROR_FIELD_CODE) or envelope.get(HOST_ERROR_FIELD_TYPE)
    message = envelope.get(HOST_ERROR_FIELD_MESSAGE) or response.text or response.reason_phrase
    retryable = envelope.get(HOST_ERROR_FIELD_RETRYABLE)
    return HostError(
        code=str(code) if code else ARTIFACT_CODE_RECORD_FAILED,
        message=_truncate(str(message)),
        retryable=retryable if isinstance(retryable, bool) else False,
        status=response.status_code,
    )


def host_error_from_exception(exc: BaseException) -> HostError:
    """把登记失败的异常收敛成结构化错误；非 HTTP 异常按不可重试的兜底码处理。"""
    if isinstance(exc, httpx.HTTPStatusError):
        return _from_response(exc.response)
    detail = str(exc) or type(exc).__name__
    return HostError(
        code=ARTIFACT_CODE_RECORD_FAILED,
        message=_truncate(f"{type(exc).__name__}: {detail}"),
        retryable=isinstance(exc, httpx.TransportError),
    )


def _entry_name(entry: Any) -> str | None:
    if not isinstance(entry, Mapping) or entry.get(HOST_ERROR_FIELD_IS_DIR):
        return None
    name = str(entry.get(HOST_ERROR_FIELD_PATH) or "").strip()
    return name or None


def directory_candidates_hint(listing: Mapping[str, Any] | None) -> str:
    """目录第一层的候选文件文案；``listing`` 为 None 表示列目录失败。"""
    if listing is None:
        return ARTIFACT_MSG_DIR_LIST_FAILED
    entries = listing.get(HOST_ERROR_FIELD_ENTRIES)
    names = [name for entry in entries or [] if (name := _entry_name(entry))]
    shown = names[:ARTIFACT_DIR_CANDIDATE_LIMIT]
    if not shown:
        return ARTIFACT_MSG_DIR_NO_CANDIDATES
    hint = ARTIFACT_MSG_DIR_CANDIDATES.format(
        limit=ARTIFACT_DIR_CANDIDATE_LIMIT, names=ARTIFACT_DIR_CANDIDATE_SEPARATOR.join(shown)
    )
    if listing.get(HOST_ERROR_FIELD_TRUNCATED) or len(names) > len(shown):
        hint += ARTIFACT_MSG_DIR_CANDIDATES_TRUNCATED
    return hint
