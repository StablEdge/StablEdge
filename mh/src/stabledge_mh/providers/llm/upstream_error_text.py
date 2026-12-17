"""Summarise non-JSON upstream error bodies before they reach user-facing messages.

Relays fronted by a CDN (Cloudflare, nginx, …) answer gateway failures with a
whole HTML error page instead of a JSON error object. Adapters used to splice
that body verbatim into ``ProviderException.message`` / ``upstream_error``,
so the desktop showed a wall of markup (e.g. a Cloudflare page titled ``relay.example.com | 524: A
timeout occurred``).

Rules implemented here (shared by every LLM adapter):

* **HTML detection** — ``content-type`` contains ``text/html`` *or* the body,
  after leading whitespace / BOM, starts with ``<!doctype`` or ``<html``
  (case-insensitive). See :func:`is_html_error_body`. User-facing paths also
  treat an HTML document embedded *anywhere* in the text (``<!doctype html`` /
  ``<html`` + space or ``>``, see :func:`contains_html_document`) as HTML, so no
  page fragment survives behind a prefix.
* **User-facing text for HTML** — only the fixed sentence
  ``上游返回 HTML 错误页（HTTP 524）`` (``上游返回 HTML 错误页`` without a status).
  The page ``<title>`` is upstream-controlled text that can leak internal relay
  hostnames (``relay.example.com | 524: A timeout occurred``), so it is **never** shown
  to users; it is only written to the diagnostic log line (cleaned, capped at
  :data:`UPSTREAM_HTML_TITLE_MAX_CHARS` characters).
* **Plain-text bodies** keep the existing behaviour (verbatim) but are capped
  at :data:`UPSTREAM_ERROR_TEXT_MAX_CHARS` characters (the ``text[:500]``
  slice every ``parse_error_body`` already applied).
* **SDK exception strings** (ark / openai / anthropic adapters) wrap the body
  behind a prefix (``Error code: 524 - <!DOCTYPE html>...``); for those an HTML
  document *anywhere* in the text is summarised, and plain text is capped at
  :data:`UPSTREAM_EXCEPTION_TEXT_MAX_CHARS`. See :func:`sanitize_exception_text`.
* **HTML inside JSON** (``error.message`` / SSE ``error`` events) is replaced
  by the same summary via :func:`scrub_html_in_error_payload`.
* **Logs** — whenever the user-facing text differs from the original (HTML
  summarised or plain text truncated), the original is written to the
  ``model_hub.upstream_error`` logger, single-line, capped at
  :data:`UPSTREAM_ERROR_LOG_MAX_CHARS` characters, with ``trace_id`` /
  ``request_id``.
* **Provider-failure log excerpt** — for upstream 4xx failures the service
  layer appends ``upstream_detail=`` (``ProviderException.upstream_error``
  serialised to one line, credentials redacted, HTML pages summarised, capped
  at :data:`UPSTREAM_ERROR_DETAIL_LOG_MAX_CHARS`) to its failure log line; see
  :func:`upstream_error_log_excerpt` and :func:`log_with_upstream_detail`.

Everything here is provider-agnostic text handling; provider-specific body
shapes stay in each adapter's ``error_mapping`` module.
"""

from __future__ import annotations

import html
import json
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger

logger = get_logger("model_hub.upstream_error")

UPSTREAM_ERROR_TEXT_MAX_CHARS = 500
"""Cap for non-HTML raw error text in user-facing messages (existing ``text[:500]``)."""

UPSTREAM_HTML_TITLE_MAX_CHARS = 120
"""Cap for the ``<title>`` excerpt written to the diagnostic log (never user-facing)."""

UPSTREAM_ERROR_LOG_MAX_CHARS = 2048
"""Cap for the original body written to the diagnostic log line."""

UPSTREAM_EXCEPTION_TEXT_MAX_CHARS = 2000
"""Cap for ``str(sdk_exception)`` spliced into messages (SDK adapters: ark / openai /
anthropic). Larger than the raw-body cap because SDK strings carry a prefix plus the
repr of a JSON error object; matches anthropic's existing ``body[:2000]``."""

UPSTREAM_ERROR_DETAIL_LOG_MAX_CHARS = 600
"""Cap for the redacted ``upstream_error`` excerpt appended to provider-failure logs."""

HTML_ERROR_PAGE_SUMMARY = "上游返回 HTML 错误页"
"""Fixed prefix of the user-facing summary for HTML error bodies."""

_HTML_CONTENT_TYPE_MARKER = "text/html"
_HTML_BODY_PREFIXES: tuple[str, ...] = ("<!doctype", "<html")
_EMBEDDED_HTML_PATTERN = re.compile(r"<!doctype\s+html|<html[\s>]", re.IGNORECASE)
_TITLE_PATTERN = re.compile(r"<title\b[^>]*>(.*?)</title\s*>", re.IGNORECASE | re.DOTALL)
_TAG_PATTERN = re.compile(r"<[^>]*>")
_WHITESPACE_PATTERN = re.compile(r"\s+")
_ELLIPSIS = "…"
# Payload keys whose string values may carry a relayed raw body / message.
_STATUS_KEYS: tuple[str, ...] = ("status_code", "http_status", "status")
_CONTENT_TYPE_HEADER = "content-type"
_REDACTED = "<redacted>"
_MAX_DEPTH_PLACEHOLDER = "<max depth>"
_REDACT_MAX_DEPTH = 32
# Key-name fragments (matched case-insensitively) whose *string* values are secrets.
_SENSITIVE_KEY_MARKERS: tuple[str, ...] = (
    "authorization",
    "api_key",
    "apikey",
    "api-key",
    "secret",
    "token",
    "password",
    "cookie",
)
# Credentials that may appear inside free text (error messages echoing a header / key):
# ``Bearer <token>`` (scheme case-insensitive) and ``sk-`` keys not glued to a longer
# word (``task-…`` / ``disk-…`` stay intact).
_SECRET_VALUE_PATTERN = re.compile(
    r"(?i:\bbearer)\s+[A-Za-z0-9._~+/=\-]+|(?<![A-Za-z0-9_\-])sk-[A-Za-z0-9_\-]{8,}"
)
_CLIENT_ERROR_STATUS_MIN = 400
_CLIENT_ERROR_STATUS_MAX = 499
_UPSTREAM_DETAIL_LOG_FIELD = " upstream_detail=%s"


@dataclass(frozen=True, slots=True)
class UpstreamErrorLogContext:
    """Identifiers attached to the diagnostic log line of a summarised body."""

    provider: str | None = None
    trace_id: str | None = None
    request_id: str | None = None

    @classmethod
    def from_relay_context(cls, relay_context: RelayContext | None) -> UpstreamErrorLogContext:
        """Build the log context from the adapter's ``RelayContext`` (``None`` → empty)."""
        if relay_context is None:
            return cls()
        return cls(
            provider=relay_context.provider.value,
            trace_id=relay_context.trace_id,
            request_id=relay_context.request_id,
        )


def is_html_error_body(text: str | None, content_type: str | None = None) -> bool:
    """Whether an upstream error body is an HTML page rather than JSON / plain text.

    :param text: decoded response body (may be ``None`` / empty).
    :param content_type: response ``content-type`` header value, if known.
    :return: ``True`` for ``text/html`` responses or bodies starting with
        ``<!doctype`` / ``<html`` (case-insensitive, leading whitespace ignored).
    """
    if isinstance(content_type, str) and _HTML_CONTENT_TYPE_MARKER in content_type.lower():
        return True
    if not isinstance(text, str) or not text:
        return False
    head = text.lstrip("\ufeff \t\r\n\f\v")[:16].lower()
    return head.startswith(_HTML_BODY_PREFIXES)


def extract_html_title(
    text: str | None, *, max_chars: int = UPSTREAM_HTML_TITLE_MAX_CHARS
) -> str | None:
    """Return the cleaned ``<title>`` text of an HTML page, or ``None``.

    Inner tags are stripped, entities unescaped, whitespace / newlines collapsed
    to single spaces; the result is capped at ``max_chars`` characters (the
    last one becomes ``…`` when cut).
    """
    if not isinstance(text, str) or not text:
        return None
    match = _TITLE_PATTERN.search(text)
    if match is None:
        return None
    title = _TAG_PATTERN.sub(" ", match.group(1))
    title = html.unescape(title)
    title = _WHITESPACE_PATTERN.sub(" ", title).strip()
    if not title:
        return None
    if max_chars > 0 and len(title) > max_chars:
        title = title[: max_chars - 1].rstrip() + _ELLIPSIS
    return title


def summarize_html_error_body(text: str | None, status_code: int | None = None) -> str:
    """Short user-facing description of an HTML error page.

    :param text: the HTML body; deliberately **not** used for the summary — no
        upstream text (``<title>`` included) may reach users because it can
        expose internal relay hostnames. Kept for call-site symmetry.
    :return: ``上游返回 HTML 错误页（HTTP 524）`` when ``status_code`` is known,
        otherwise ``上游返回 HTML 错误页``.
    """
    del text  # intentionally unused: user-facing text carries no upstream content
    summary = HTML_ERROR_PAGE_SUMMARY
    if isinstance(status_code, int) and not isinstance(status_code, bool) and status_code > 0:
        summary = f"{summary}（HTTP {status_code}）"
    return summary


def response_content_type(headers: Mapping[str, str] | None) -> str | None:
    """Case-insensitive ``content-type`` lookup on an adapter's response headers."""
    if not headers:
        return None
    for key, value in headers.items():
        if isinstance(key, str) and key.lower() == _CONTENT_TYPE_HEADER:
            return value if isinstance(value, str) else None
    return None


def _clip_for_log(text: str) -> str:
    clipped = text[:UPSTREAM_ERROR_LOG_MAX_CHARS]
    clipped = clipped.replace("\r", "\\r").replace("\n", "\\n")
    if len(text) > UPSTREAM_ERROR_LOG_MAX_CHARS:
        clipped = f"{clipped}...<truncated, {len(text)} chars total>"
    return clipped


def log_upstream_error_body(
    text: str,
    *,
    status_code: int | None,
    content_type: str | None,
    is_html: bool,
    log_context: UpstreamErrorLogContext | None,
    source: str,
) -> None:
    """Write the original upstream error body to the diagnostic log (clipped, one line).

    For HTML bodies the cleaned ``<title>`` (capped at
    :data:`UPSTREAM_HTML_TITLE_MAX_CHARS`) is logged as ``title=`` — this log line
    is the only place the title is kept.
    """
    context = log_context or UpstreamErrorLogContext()
    title = extract_html_title(text) if is_html else None
    logger.warning(
        "upstream error body summarised source=%s provider=%s status_code=%s "
        "content_type=%s is_html=%s original_chars=%d trace_id=%s request_id=%s "
        "title=%r body=%s",
        source,
        context.provider,
        status_code,
        content_type,
        is_html,
        len(text),
        context.trace_id,
        context.request_id,
        title,
        _clip_for_log(text),
    )


def sanitize_upstream_error_text(
    text: str | None,
    *,
    status_code: int | None = None,
    content_type: str | None = None,
    max_chars: int = UPSTREAM_ERROR_TEXT_MAX_CHARS,
    log_context: UpstreamErrorLogContext | None = None,
    source: str = "http_body",
) -> str:
    """User-facing form of a raw (non-JSON) upstream error text.

    * HTML (:func:`is_html_error_body`, or an HTML document embedded anywhere,
      :func:`contains_html_document`) → :func:`summarize_html_error_body`
      (original logged).
    * Plain text longer than ``max_chars`` → ``text[:max_chars]`` (original logged).
    * Otherwise returned unchanged, nothing logged.
    """
    if not isinstance(text, str) or not text:
        return "" if text is None else str(text)
    if is_html_error_body(text, content_type) or contains_html_document(text):
        log_upstream_error_body(
            text,
            status_code=status_code,
            content_type=content_type,
            is_html=True,
            log_context=log_context,
            source=source,
        )
        return summarize_html_error_body(text, status_code)
    if max_chars > 0 and len(text) > max_chars:
        log_upstream_error_body(
            text,
            status_code=status_code,
            content_type=content_type,
            is_html=False,
            log_context=log_context,
            source=source,
        )
        return text[:max_chars]
    return text


def contains_html_document(text: str | None) -> bool:
    """Whether ``text`` embeds an HTML document anywhere (``<!DOCTYPE html`` / ``<html``).

    Used only for SDK exception strings, which wrap the body behind a prefix
    (``Error code: 524 - <!DOCTYPE html>...``, ``<Response [524]>: <html>...``) so
    the start-of-body rule of :func:`is_html_error_body` cannot see it.
    """
    if not isinstance(text, str) or not text:
        return False
    return _EMBEDDED_HTML_PATTERN.search(text) is not None


def sanitize_exception_text(
    exc: BaseException,
    *,
    status_code: int | None = None,
    max_chars: int = UPSTREAM_EXCEPTION_TEXT_MAX_CHARS,
    log_context: UpstreamErrorLogContext | None = None,
    source: str = "sdk_exception",
) -> str:
    """User-facing form of ``str(exc)`` for SDK-raised upstream errors.

    Same rules as :func:`sanitize_upstream_error_text`, plus: the HTML check
    also honours the SDK response ``content-type`` (``exc.response.headers``)
    and HTML documents embedded after an SDK prefix.
    """
    response = getattr(exc, "response", None)
    headers = getattr(response, "headers", None)
    content_type = response_content_type(headers) if isinstance(headers, Mapping) else None
    return sanitize_wrapped_error_text(
        str(exc),
        status_code=status_code,
        content_type=content_type,
        max_chars=max_chars,
        log_context=log_context,
        source=source,
    )


def sanitize_wrapped_error_text(
    text: str,
    *,
    status_code: int | None = None,
    content_type: str | None = None,
    max_chars: int = UPSTREAM_EXCEPTION_TEXT_MAX_CHARS,
    log_context: UpstreamErrorLogContext | None = None,
    source: str = "sdk_exception",
) -> str:
    """Like :func:`sanitize_upstream_error_text` for text that wraps the body behind a
    prefix (SDK exception strings): an HTML document anywhere in it is summarised
    (same rule as :func:`sanitize_upstream_error_text`; only the default cap differs).
    """
    return sanitize_upstream_error_text(
        text,
        status_code=status_code,
        content_type=content_type,
        max_chars=max_chars,
        log_context=log_context,
        source=source,
    )


def build_raw_text_error_info(
    text: str,
    *,
    status_code: int | None = None,
    content_type: str | None = None,
    log_context: UpstreamErrorLogContext | None = None,
) -> dict[str, Any]:
    """``parse_error_body`` fallback for non-JSON bodies: ``{"raw_text": <sanitised>}``."""
    return {
        "raw_text": sanitize_upstream_error_text(
            text,
            status_code=status_code,
            content_type=content_type,
            log_context=log_context,
        )
    }


def _status_from_payload(payload: Mapping[str, Any]) -> int | None:
    candidates: list[Mapping[str, Any]] = [payload]
    inner = payload.get("error")
    if isinstance(inner, Mapping):
        candidates.insert(0, inner)
    for candidate in candidates:
        for key in _STATUS_KEYS:
            value = candidate.get(key)
            if isinstance(value, bool):
                continue
            if isinstance(value, int) and value > 0:
                return value
            if isinstance(value, str) and value.strip().isdigit():
                return int(value.strip())
    return None


def _scrub_value(
    value: Any,
    *,
    status_code: int | None,
    log_context: UpstreamErrorLogContext | None,
    source: str,
) -> Any:
    if isinstance(value, str):
        if is_html_error_body(value) or contains_html_document(value):
            log_upstream_error_body(
                value,
                status_code=status_code,
                content_type=None,
                is_html=True,
                log_context=log_context,
                source=source,
            )
            return summarize_html_error_body(value, status_code)
        return value
    if isinstance(value, Mapping):
        return {
            key: _scrub_value(item, status_code=status_code, log_context=log_context, source=source)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [
            _scrub_value(item, status_code=status_code, log_context=log_context, source=source)
            for item in value
        ]
    return value


def scrub_html_in_error_payload(
    payload: dict[str, Any] | None,
    *,
    status_code: int | None = None,
    log_context: UpstreamErrorLogContext | None = None,
    source: str = "error_payload",
) -> dict[str, Any] | None:
    """Copy of a parsed error payload with every HTML-page string summarised.

    Relays sometimes wrap the CDN page inside JSON (``{"error": {"message":
    "<!DOCTYPE html>…"}}``) or inside an SSE ``error`` event; status / type /
    code fields are left untouched so classification is unaffected. When
    ``status_code`` is not given, the payload's own ``status_code`` /
    ``http_status`` / ``status`` field (top level or under ``error``) is used.
    Non-dict input is returned as-is.
    """
    if not isinstance(payload, dict):
        return payload
    effective_status = status_code if status_code is not None else _status_from_payload(payload)
    scrubbed = _scrub_value(
        payload, status_code=effective_status, log_context=log_context, source=source
    )
    return scrubbed if isinstance(scrubbed, dict) else payload


def _is_sensitive_key(key: object) -> bool:
    lowered = str(key).lower()
    return any(marker in lowered for marker in _SENSITIVE_KEY_MARKERS)


def _redact_text_for_log(text: str, *, sensitive: bool, status_code: int | None) -> str:
    if sensitive:
        return _REDACTED
    if is_html_error_body(text) or contains_html_document(text):
        return summarize_html_error_body(text, status_code)
    return _SECRET_VALUE_PATTERN.sub(_REDACTED, text)


def _redact_for_log(
    value: Any,
    *,
    sensitive: bool,
    status_code: int | None,
    depth: int,
) -> Any:
    """JSON-ready copy of ``value`` with secrets redacted and HTML pages summarised.

    ``sensitive`` is inherited by everything nested under a sensitive key, but only
    string values are replaced: numbers / booleans / ``None`` are kept, so counters
    such as ``prompt_tokens`` survive. Non-JSON scalars are stringified first so
    their text is redacted too.
    """
    if depth > _REDACT_MAX_DEPTH:
        return _MAX_DEPTH_PLACEHOLDER
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return _redact_text_for_log(value, sensitive=sensitive, status_code=status_code)
    if isinstance(value, (bytes, bytearray)):
        decoded = bytes(value).decode("utf-8", errors="replace")
        return _redact_text_for_log(decoded, sensitive=sensitive, status_code=status_code)
    if isinstance(value, Mapping):
        return {
            str(key): _redact_for_log(
                item,
                sensitive=sensitive or _is_sensitive_key(key),
                status_code=status_code,
                depth=depth + 1,
            )
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple, set, frozenset)):
        return [
            _redact_for_log(item, sensitive=sensitive, status_code=status_code, depth=depth + 1)
            for item in value
        ]
    return _redact_text_for_log(str(value), sensitive=sensitive, status_code=status_code)


def upstream_error_log_excerpt(
    payload: Mapping[str, Any] | None,
    *,
    max_chars: int = UPSTREAM_ERROR_DETAIL_LOG_MAX_CHARS,
) -> str | None:
    """Single-line, redacted excerpt of an ``upstream_error`` payload for log lines.

    * String values under keys containing ``authorization`` / ``api_key`` /
      ``apikey`` / ``api-key`` / ``secret`` / ``token`` / ``password`` /
      ``cookie`` (case-insensitive) become ``<redacted>``; numeric values are kept
      (``prompt_tokens`` stays a count).
    * ``Bearer …`` and ``sk-…`` credentials inside any string become ``<redacted>``.
    * HTML pages are replaced by :func:`summarize_html_error_body` (never logged raw).
    * Serialised with ``json.dumps(ensure_ascii=False, sort_keys=True)``; CR / LF
      are escaped, and the text is capped at ``max_chars`` with a
      ``...<truncated, N chars total>`` marker (``max_chars <= 0`` disables the cap).

    :param payload: ``ProviderException.upstream_error`` (any ``Mapping``).
    :param max_chars: maximum characters kept before the truncation marker.
    :return: the excerpt, or ``None`` for an empty / non-``Mapping`` payload.
    """
    if not isinstance(payload, Mapping) or not payload:
        return None
    redacted = _redact_for_log(
        payload, sensitive=False, status_code=_status_from_payload(payload), depth=0
    )
    try:
        text = json.dumps(redacted, ensure_ascii=False, sort_keys=True, default=str)
    except (TypeError, ValueError):
        return None
    text = text.replace("\r", "\\r").replace("\n", "\\n")
    if max_chars > 0 and len(text) > max_chars:
        return f"{text[:max_chars]}...<truncated, {len(text)} chars total>"
    return text


def upstream_client_error_log_excerpt(exc: BaseException | None) -> str | None:
    """Excerpt of ``exc.upstream_error`` when ``exc.status_code`` is an HTTP 4xx.

    Attributes are read with ``getattr`` so any provider exception shape works.

    :return: :func:`upstream_error_log_excerpt` of the payload, or ``None`` when the
        status is missing / not 400-499 or there is no ``Mapping`` payload.
    """
    status_code = getattr(exc, "status_code", None)
    if isinstance(status_code, bool) or not isinstance(status_code, int):
        return None
    if not _CLIENT_ERROR_STATUS_MIN <= status_code <= _CLIENT_ERROR_STATUS_MAX:
        return None
    payload = getattr(exc, "upstream_error", None)
    if not isinstance(payload, Mapping):
        return None
    return upstream_error_log_excerpt(payload)


def log_with_upstream_detail(
    emit: Callable[..., None],
    exc: BaseException | None,
    message: str,
    *args: object,
) -> None:
    """Emit a provider-failure log line, appending ``upstream_detail=`` for 4xx.

    When :func:`upstream_client_error_log_excerpt` yields nothing (non-4xx, no
    payload) the line is emitted exactly as ``emit(message, *args)`` would.
    ``stacklevel=2`` keeps the caller's location on the log record.

    :param emit: bound logger method, e.g. ``logger.warning``.
    :param exc: the provider exception being logged.
    :param message: %-style format string of the original log line.
    :param args: the original format arguments.
    """
    detail = upstream_client_error_log_excerpt(exc)
    if detail is None:
        emit(message, *args, stacklevel=2)
        return
    emit(message + _UPSTREAM_DETAIL_LOG_FIELD, *args, detail, stacklevel=2)


__all__ = [
    "HTML_ERROR_PAGE_SUMMARY",
    "UPSTREAM_ERROR_DETAIL_LOG_MAX_CHARS",
    "UPSTREAM_ERROR_LOG_MAX_CHARS",
    "UPSTREAM_ERROR_TEXT_MAX_CHARS",
    "UPSTREAM_EXCEPTION_TEXT_MAX_CHARS",
    "UPSTREAM_HTML_TITLE_MAX_CHARS",
    "UpstreamErrorLogContext",
    "build_raw_text_error_info",
    "contains_html_document",
    "extract_html_title",
    "is_html_error_body",
    "log_upstream_error_body",
    "log_with_upstream_detail",
    "response_content_type",
    "sanitize_exception_text",
    "sanitize_upstream_error_text",
    "sanitize_wrapped_error_text",
    "scrub_html_in_error_payload",
    "summarize_html_error_body",
    "upstream_client_error_log_excerpt",
    "upstream_error_log_excerpt",
]
