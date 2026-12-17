"""Outermost ASGI middleware of the Me core: tokens, body limit, usage attribution.

Pure ASGI on purpose: exceptions raised in middleware never reach FastAPI's
exception handlers, so refusals are written here directly in the
``CommonResponse`` shape (§6.2).

Route classes:

* public: ``GET /v1/health``;
* config token only: ``/v1/config/*``, ``/v1/lite/*``, ``DELETE /v1/usage/records``;
* either token: other ``GET /v1/usage/*``;
* call token: everything else (model, file, task routes).

A valid token of the wrong class gets 403; a missing or unknown token 401.
Model routes also accept ``x-api-key`` so Anthropic-style clients work.

Body limits: ``server.max_request_body_mib`` for every route except the
speech upload routes, which take the audio limit (``max_upload_bytes`` of
``GET /v1/asr/models`` plus 1 MiB of form fields) and are never buffered:
the body streams to the route (multipart parts spool to disk, the audio
store copies it in chunks) and the bytes are counted on the way, so a
chunked upload without ``Content-Length`` is cut off at the same limit
with the same 413.

Expected config revision, for HTTP clients (the Me component checks in-process and never sends
the header): ``X-Expected-Config-Revision`` on non-streaming ``POST /v1/messages``
runs the call only when it equals the active revision (else 409
``CONFIG_REVISION_MISMATCH`` with ``details.active_revision``, nothing sent,
no usage row) and pins that config snapshot for the whole call. Any other
route, or a streaming body, gets 400 ``CONFIG_REVISION_UNSUPPORTED``.
"""

from __future__ import annotations

import json
import secrets
from collections.abc import Awaitable, Callable, MutableMapping
from enum import Enum
from typing import Any

from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.config_store import ConfigStore, pin_snapshot, unpin_snapshot
from stabledge_mh.lite.constants import (
    CONFIG_REVISION_MISMATCH,
    CONFIG_REVISION_UNSUPPORTED,
    HEADER_AUTHORIZATION,
    HEADER_EXPECTED_CONFIG_REVISION,
    HEADER_USAGE_CONVERSATION_ID,
    HEADER_USAGE_PURPOSE,
    HEADER_USAGE_TAG,
    HEADER_X_API_KEY,
    LITE_AUTH_FAILED,
    LITE_AUTH_FORBIDDEN,
    LITE_AUTH_REQUIRED,
    LITE_CONFIG_PREFIX,
    LITE_HEALTH_ROUTE,
    LITE_SYSTEM_PREFIX,
    LITE_USAGE_PREFIX,
    LITE_USAGE_RECORDS_ROUTE,
    USAGE_HEADER_MAX_LENGTH,
    USAGE_OUTCOME_ERROR,
)
from stabledge_mh.lite.errors import error_payload
from stabledge_mh.lite.tokens import LiteTokens
from stabledge_mh.lite.usage_context import (
    UPLOAD_BODY_LIMIT_BYTES,
    UPLOAD_USAGE_ENDPOINTS,
    USAGE_ENDPOINT_MESSAGES,
    USAGE_ENDPOINTS,
    UsageRequestContext,
    bind_usage_context,
    current_attempt_counter,
    reset_usage_context,
)
from stabledge_mh.lite.usage_store import UsageRow, UsageStore

logger = get_logger("model_hub.lite.guard")

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]

_BYTES_PER_MIB = 1024 * 1024
_ERROR_BODY_CAPTURE_BYTES = 64 * 1024
_BEARER_PREFIX = "bearer "
_PAYLOAD_TOO_LARGE = "PAYLOAD_TOO_LARGE"


class RouteClass(str, Enum):
    PUBLIC = "public"
    CONFIG = "config"
    EITHER = "either"
    CALL = "call"


class TokenKind(str, Enum):
    CALL = "call"
    CONFIG = "config"


def _under(path: str, prefix: str) -> bool:
    return path == prefix or path.startswith(prefix + "/")


def classify_route(method: str, path: str) -> RouteClass:
    if method == "GET" and path == LITE_HEALTH_ROUTE:
        return RouteClass.PUBLIC
    if _under(path, LITE_CONFIG_PREFIX) or _under(path, LITE_SYSTEM_PREFIX):
        return RouteClass.CONFIG
    if _under(path, LITE_USAGE_PREFIX):
        if method == "DELETE" and path == LITE_USAGE_RECORDS_ROUTE:
            return RouteClass.CONFIG
        return RouteClass.EITHER
    return RouteClass.CALL


def _headers(scope: Scope) -> dict[str, str]:
    result: dict[str, str] = {}
    for raw_name, raw_value in scope.get("headers") or []:
        name = raw_name.decode("latin-1").lower()
        result.setdefault(name, raw_value.decode("latin-1"))
    return result


def _presented_token(headers: dict[str, str]) -> str | None:
    authorization = headers.get(HEADER_AUTHORIZATION)
    if authorization and authorization.lower().startswith(_BEARER_PREFIX):
        token = authorization[len(_BEARER_PREFIX) :].strip()
        if token:
            return token
    api_key = headers.get(HEADER_X_API_KEY)
    return api_key.strip() if api_key and api_key.strip() else None


def _short_header(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value[:USAGE_HEADER_MAX_LENGTH] or None


class LiteGuardMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        tokens: LiteTokens,
        config_store: ConfigStore,
        usage_store: UsageStore,
    ) -> None:
        self._app = app
        self._tokens = tokens
        self._config_store = config_store
        self._usage_store = usage_store

    def _token_kind(self, presented: str) -> TokenKind | None:
        # Compare against both so timing does not reveal which one matched.
        is_call = secrets.compare_digest(presented.encode(), self._tokens.call_token.encode())
        is_config = secrets.compare_digest(presented.encode(), self._tokens.config_token.encode())
        if is_call:
            return TokenKind.CALL
        if is_config:
            return TokenKind.CONFIG
        return None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return
        method = str(scope.get("method", "GET")).upper()
        path = str(scope.get("path", ""))
        headers = _headers(scope)
        route_class = classify_route(method, path)
        if route_class is not RouteClass.PUBLIC:
            refusal = self._authorize(route_class, headers)
            if refusal is not None:
                status, code, message = refusal
                await _send_error(send, status, code, message)
                return
        upload_target = UPLOAD_USAGE_ENDPOINTS.get(path) if method == "POST" else None
        if upload_target is not None:
            limit = UPLOAD_BODY_LIMIT_BYTES
        else:
            limit = self._config_store.current.server.max_request_body_mib * _BYTES_PER_MIB
        declared = headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > limit:
            await _send_error(send, 413, _PAYLOAD_TOO_LARGE, "request body is too large")
            return
        if upload_target is not None:
            await self._call_upload_route(scope, receive, send, headers, upload_target)
            return
        usage_target = USAGE_ENDPOINTS.get(path) if method == "POST" else None
        if usage_target is None:
            await self._app(scope, receive, send)
            return
        await self._call_model_route(scope, receive, send, headers, usage_target, limit)

    def _authorize(
        self, route_class: RouteClass, headers: dict[str, str]
    ) -> tuple[int, str, str] | None:
        presented = _presented_token(headers)
        if presented is None:
            return 401, LITE_AUTH_REQUIRED, "missing local token"
        kind = self._token_kind(presented)
        if kind is None:
            return 401, LITE_AUTH_FAILED, "invalid local token"
        if route_class is RouteClass.EITHER:
            return None
        if route_class is RouteClass.CONFIG and kind is not TokenKind.CONFIG:
            return 403, LITE_AUTH_FORBIDDEN, "this route needs the config token"
        if route_class is RouteClass.CALL and kind is not TokenKind.CALL:
            return 403, LITE_AUTH_FORBIDDEN, "this route needs the call token"
        return None

    async def _call_upload_route(
        self,
        scope: Scope,
        receive: Receive,
        send: Send,
        headers: dict[str, str],
        usage_target: tuple[str, str],
    ) -> None:
        """Bind attribution and stream the body through, counting its bytes.

        Past the limit the route sees a disconnect (its body parsing fails),
        whatever it answers is dropped and the client gets 413 instead.
        """
        endpoint, modality = usage_target
        conversation_id, purpose = usage_attribution(headers)
        received = 0
        exceeded = False
        forwarded = False

        async def counted_receive() -> Message:
            nonlocal received, exceeded
            if exceeded:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > UPLOAD_BODY_LIMIT_BYTES:
                    exceeded = True
                    return {"type": "http.disconnect"}
            return message

        async def guarded_send(message: Message) -> None:
            nonlocal forwarded
            if exceeded and not forwarded:
                return  # replaced by the 413 below
            if message["type"] == "http.response.start":
                forwarded = True
            await send(message)

        token = bind_usage_context(
            UsageRequestContext(
                endpoint=endpoint,
                modality=modality,
                conversation_id=conversation_id,
                purpose=purpose,
            )
        )
        try:
            await self._app(scope, counted_receive, guarded_send)
        except Exception:
            if not (exceeded and not forwarded):
                raise
        finally:
            reset_usage_context(token)
        if exceeded and not forwarded:
            await _send_error(send, 413, _PAYLOAD_TOO_LARGE, "request body is too large")

    async def _call_model_route(
        self,
        scope: Scope,
        receive: Receive,
        send: Send,
        headers: dict[str, str],
        usage_target: tuple[str, str],
        limit: int,
    ) -> None:
        body = bytearray()
        more = True
        while more:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body.extend(message.get("body", b""))
            more = bool(message.get("more_body"))
            if len(body) > limit:
                await _send_error(send, 413, _PAYLOAD_TOO_LARGE, "request body is too large")
                return
        replayed = False

        async def replay() -> Message:
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}
            return await receive()

        endpoint, modality = usage_target
        pin_token: object | None = None
        expected = (headers.get(HEADER_EXPECTED_CONFIG_REVISION) or "").strip()
        if expected:
            snapshot = self._config_store.snapshot()
            refusal = _revision_refusal(endpoint, bytes(body), expected, snapshot.active_revision)
            if refusal is not None:
                status, code, message, details = refusal
                await _send_error(send, status, code, message, details=details, retryable=False)
                return
            pin_token = pin_snapshot(self._config_store, snapshot)
        conversation_id, purpose = usage_attribution(headers)
        context = UsageRequestContext(
            endpoint=endpoint,
            modality=modality,
            conversation_id=conversation_id,
            purpose=purpose,
        )
        status_holder: dict[str, Any] = {"status": 200}
        error_body = bytearray()

        async def capture(message: Message) -> None:
            if message["type"] == "http.response.start":
                status_holder["status"] = int(message["status"])
            elif message["type"] == "http.response.body" and status_holder["status"] >= 400:
                room = _ERROR_BODY_CAPTURE_BYTES - len(error_body)
                if room > 0:
                    error_body.extend(message.get("body", b"")[:room])
            await send(message)

        scope.setdefault("state", {})
        token = bind_usage_context(context)
        try:
            await self._app(scope, replay, capture)
        finally:
            reset_usage_context(token)
            try:
                if status_holder["status"] >= 400 and not context.recorded:
                    await self._record_failure(
                        scope, bytes(body), bytes(error_body), context, status_holder["status"]
                    )
            finally:
                if pin_token is not None:
                    unpin_snapshot(pin_token)

    async def _record_failure(
        self,
        scope: Scope,
        request_body: bytes,
        error_body: bytes,
        context: UsageRequestContext,
        status: int,
    ) -> None:
        config = self._config_store.current
        if not config.server.usage_log:
            return
        model_id = _model_id_from_body(request_body)
        if model_id is None:
            return
        model = config.model(model_id)
        state = scope.get("state") or {}
        attempts = current_attempt_counter()
        try:
            await self._usage_store.insert(
                UsageRow(
                    modality=context.modality,
                    endpoint=context.endpoint,
                    model_id=model_id,
                    provider_id=model.provider if model is not None else None,
                    outcome=USAGE_OUTCOME_ERROR,
                    request_id=state.get("request_id"),
                    trace_id=state.get("trace_id"),
                    conversation_id=context.conversation_id,
                    purpose=context.purpose,
                    error_code=_error_code_from_body(error_body) or f"HTTP_{status}",
                    duration_ms=context.elapsed_ms(),
                    upstream_attempts=attempts.count if attempts is not None else None,
                )
            )
        except Exception:  # noqa: BLE001 - the ledger must never break a response
            logger.exception("usage_record failure row not written")


def usage_attribution(headers: dict[str, str]) -> tuple[str | None, str | None]:
    """``(conversation_id, purpose)`` from the usage headers.

    The two separate headers win; otherwise the desktop's combined
    ``X-Usage-Tag: <thread_id>[:<kind>]`` is split at the first colon.
    """
    conversation_id = _short_header(headers.get(HEADER_USAGE_CONVERSATION_ID))
    purpose = _short_header(headers.get(HEADER_USAGE_PURPOSE))
    tag = _short_header(headers.get(HEADER_USAGE_TAG))
    if tag is not None:
        head, _, tail = tag.partition(":")
        conversation_id = conversation_id or _short_header(head)
        purpose = purpose or _short_header(tail)
    return conversation_id, purpose


def _model_id_from_body(body: bytes) -> str | None:
    try:
        payload = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(payload, dict):
        return None
    for key in ("model_id", "model"):
        value = payload.get(key)
        if isinstance(value, str) and value:
            return value[:100]
    return None


def _wants_stream(body: bytes) -> bool:
    try:
        payload = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return False
    return isinstance(payload, dict) and payload.get("stream") is True


def _revision_refusal(
    endpoint: str, body: bytes, expected: str, active: str
) -> tuple[int, str, str, dict[str, Any] | None] | None:
    """Why a call with an expected config revision is refused, or ``None``."""
    if endpoint != USAGE_ENDPOINT_MESSAGES or _wants_stream(body):
        message = "an expected config revision is only accepted on non-streaming messages"
        return 400, CONFIG_REVISION_UNSUPPORTED, message, None
    if expected != active:
        details = {"active_revision": active, "expected_revision": expected[:100]}
        message = "the active config revision is not the expected one"
        return 409, CONFIG_REVISION_MISMATCH, message, details
    return None


def _error_code_from_body(body: bytes) -> str | None:
    try:
        payload = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return None
    if isinstance(payload, dict):
        code = payload.get("error_code")
        if isinstance(code, str) and code:
            return code[:100]
    return None


async def _send_error(
    send: Send,
    status: int,
    code: str,
    message: str,
    *,
    details: dict[str, Any] | None = None,
    retryable: bool | None = None,
) -> None:
    payload = error_payload(
        error_code=code, message=message, trace_id=None, request_id=None, details=details
    )
    if retryable is not None:
        payload["retryable"] = retryable
    body = json.dumps(payload).encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode("ascii")),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


__all__ = ["LiteGuardMiddleware", "RouteClass", "classify_route", "usage_attribution"]
