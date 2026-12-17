"""The Me core wired for in-process use (behind :class:`app.lite.component.api.MeCore`).

Imported only from :meth:`MeCore.start`. Import order matters and is fixed
here, before any other core module loads:

1. ``MH_DISTRIBUTION=me`` (settings read it once and cache it);
2. MH's ``get_logger`` stops attaching stderr handlers: records of the
   ``model_hub`` logger tree are forwarded to the sidecar's logger instead
   (the sidecar's stdio may be a protocol channel);
3. ``provider_runtime_catalog`` before its lookup module (import cycle).

Runtime differences from ``python -m app.lite serve`` (cli.py ``_run_locked``):
no port, no uvicorn, no instance lock (the sidecar is the only user of the
data directory), tokens are random per start and never leave the process,
keys and trust belong to the host (:mod:`.host`), and every upstream request
goes through the sidecar's transport (:mod:`.upstream`).
"""

# ruff: noqa: E402 - the import order above is the point of this module

from __future__ import annotations

import logging
import os

os.environ["MH_DISTRIBUTION"] = "me"

from stabledge_mh.infra.logging import logger as _mh_logger_module

_MH_ROOT_LOGGER = "model_hub"


def _component_get_logger(name: str = _MH_ROOT_LOGGER) -> logging.Logger:
    return logging.getLogger(name)


_mh_logger_module.get_logger = _component_get_logger


class _ForwardHandler(logging.Handler):
    """Hands ``model_hub.*`` records to the sidecar's logger."""

    def __init__(self) -> None:
        super().__init__(logging.NOTSET)
        self.target: logging.Logger | None = None

    def emit(self, record: logging.LogRecord) -> None:
        target = self.target
        if target is not None and target.isEnabledFor(record.levelno):
            target.handle(record)


_FORWARD = _ForwardHandler()
_mh_root = logging.getLogger(_MH_ROOT_LOGGER)
_mh_root.handlers = [_FORWARD]
_mh_root.propagate = False
if _mh_root.level == logging.NOTSET:
    _mh_root.setLevel(logging.INFO)

import asyncio
import contextlib
import contextvars
import json
import secrets
from collections.abc import AsyncIterator, Mapping
from pathlib import Path
from typing import Any, Final
from urllib.parse import quote

import httpx

import stabledge_mh.providers.llm.provider_runtime_catalog  # noqa: F401 - before the lookup module
from stabledge_mh.config.asr_constants import (
    ASR_MODELS_ROUTE,
    ASR_TEXT_ROUTE,
    ASR_TEXT_SPK_ROUTE,
    ASR_TEXT_SPK_TIME_ROUTE,
)
from stabledge_mh.config.constants import (
    IMAGE_EDITS_PATH,
    IMAGE_GENERATIONS_PATH,
    IMAGE_JOB_IDEMPOTENCY_HEADER,
    IMAGE_TASK_CANCEL_PATH,
    IMAGE_TASK_DETAIL_PATH,
    VIDEO_GENERATION_TASK_PATH,
    VIDEO_GENERATIONS_PATH,
    VIDEO_TASK_CANCEL_PATH,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.lite.app_factory import create_lite_app
from stabledge_mh.lite.component.api import (
    CONFIG_REVISION_MISMATCH,
    CONFIG_REVISION_UNSUPPORTED,
    INVALID_CALL_CONTEXT,
    ME_CORE_BAD_RESPONSE,
    ME_CORE_DEADLINE_EXCEEDED,
    ME_CORE_START_FAILED,
    RESERVED_ERROR_CODES,
    UPSTREAM_ATTEMPT_LIMIT_REACHED,
    UPSTREAM_ATTEMPTS_UNBOUNDED,
    CallContext,
    CoreError,
    StreamEvent,
)
from stabledge_mh.lite.component.asgi import AsgiExchange, AsgiRequest, CoreCallFailedError
from stabledge_mh.lite.component.host import HostKeyBroker, HostTrust
from stabledge_mh.lite.component.upstream import (
    DenialLedger,
    UpstreamDenial,
    UpstreamRouting,
    bind_ledger,
    install_client_hook,
    routed_context,
)
from stabledge_mh.lite.config_store import ConfigSnapshot, ConfigStore, pin_snapshot
from stabledge_mh.lite.constants import (
    CORE_DB_TOO_NEW,
    HEADER_AUTHORIZATION,
    HEADER_RETRY_AFTER,
    HEADER_USAGE_CONVERSATION_ID,
    HEADER_USAGE_PURPOSE,
    LITE_FILE_NOT_FOUND,
    RESULT_FILE_DOWNLOAD_FAILED,
)
from stabledge_mh.lite.core_db import CoreDatabase, CoreDatabaseVersionError
from stabledge_mh.lite.effective_view import model_max_upstream_attempts
from stabledge_mh.lite.errors import LiteHttpError
from stabledge_mh.lite.file_store import (
    LocalObjectStorage,
    SqliteUploadedFileRepository,
    UnsafeObjectKeyError,
)
from stabledge_mh.lite.guard import RouteClass, classify_route
from stabledge_mh.lite.media_files import ReferenceInliner, is_data_image, local_file_id
from stabledge_mh.lite.paths import DataDirUnavailableError, LiteDataDir
from stabledge_mh.lite.routes_misc import public_models_body
from stabledge_mh.lite.runtime import LiteRuntime
from stabledge_mh.lite.tokens import LiteTokens
from stabledge_mh.lite.usage_context import UpstreamAttemptCounter, bind_attempt_counter
from stabledge_mh.lite.usage_store import UsageStore

ME_CORE_DATA_DIR_UNAVAILABLE: Final[str] = "ME_CORE_DATA_DIR_UNAVAILABLE"
ME_CORE_CALL_FAILED: Final[str] = "ME_CORE_CALL_FAILED"

_IMAGE_URLS: Final[str] = "image_urls"
_IDEMPOTENT_SUBMIT_PATHS: Final[frozenset[str]] = frozenset(
    {IMAGE_GENERATIONS_PATH, IMAGE_EDITS_PATH, VIDEO_GENERATIONS_PATH}
)
_TASK_STATUS_FAILED: Final[str] = "failed"
#: ``retryable`` of a failed image task: resubmitting
#: may succeed. Everything else (quota, auth, content filter, validation,
#: result too large ...) is ``False``. Retrying costs money; the caller decides.
_RETRYABLE_TASK_CODES: Final[frozenset[str]] = frozenset(
    {
        ErrorCodeEnum.PROVIDER_RATE_LIMITED.value,
        ErrorCodeEnum.PROVIDER_OVERLOADED.value,
        ErrorCodeEnum.PROVIDER_CONNECT_TIMEOUT.value,
        ErrorCodeEnum.PROVIDER_READ_TIMEOUT.value,
        ErrorCodeEnum.PROVIDER_TIMEOUT.value,
        ErrorCodeEnum.PROVIDER_CONNECTION_FAILED.value,
        ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED.value,
        ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
        RESULT_FILE_DOWNLOAD_FAILED,
    }
)

_MESSAGES_PATH: Final[str] = "/v1/messages"
_ASR_PREFIX: Final[str] = "/v1"
_ASR_MODE_ROUTES: Final[dict[str, str]] = {
    "text": ASR_TEXT_ROUTE,
    "text_spk": ASR_TEXT_SPK_ROUTE,
    "text-spk": ASR_TEXT_SPK_ROUTE,
    "text_spk_time": ASR_TEXT_SPK_TIME_ROUTE,
    "text-spk-time": ASR_TEXT_SPK_TIME_ROUTE,
}
_ASR_MODE_OPTION: Final[str] = "mode"
_ASR_FILE_FIELD: Final[str] = "audio_file"
_JSON: Final[str] = "application/json"
_HEADER_CONTENT_TYPE: Final[str] = "content-type"
_HEADER_ACCEPT_LANGUAGE: Final[str] = "accept-language"
_SSE_DONE: Final[str] = "[DONE]"
_EVENT_ERROR: Final[str] = "error"
_STREAM_ERROR: Final[str] = "STREAM_ERROR"
_TOKEN_BYTES: Final[int] = 32
_HTTP_ERROR_MIN: Final[int] = 400
_DENIAL_STATUS: Final[int] = 403
_INVALID_CALL_CONTEXT_STATUS: Final[int] = 400
_UNBOUNDED_STATUS: Final[int] = 422
_ATTEMPT_LIMIT_STATUS: Final[int] = 502
_DETAIL_ORIGIN: Final[str] = "origin"
#: Codes MH's own mapping gives a transport failure (or the failover giving up
#: after it); when the call saw a host denial, the denial is reported instead.
#: Real upstream answers (429, 401 ...) keep their own codes.
_TRANSPORT_CODES: Final[frozenset[str]] = frozenset(
    {
        ErrorCodeEnum.PROVIDER_CONNECTION_FAILED.value,
        ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
        ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE.value,
        # the stream path reports any transport error as a disconnect
        ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED.value,
    }
)


def component_version() -> str:
    try:
        from stabledge_mh._version import __version__  # written into the wheel by the packer
    except ImportError:
        return "0.0.0+dev"
    return str(__version__)


def start_failure(exc: BaseException) -> tuple[str, str]:
    """``(code, message)`` of a failed start."""
    if isinstance(exc, CoreDatabaseVersionError):
        return CORE_DB_TOO_NEW, str(exc)
    if isinstance(exc, (DataDirUnavailableError, OSError)):
        return ME_CORE_DATA_DIR_UNAVAILABLE, str(exc)
    return ME_CORE_START_FAILED, f"{type(exc).__name__}: {exc}"


def _error_from_body(status: int, headers: Mapping[str, str], raw: bytes) -> CoreError:
    """:class:`CoreError` from an error response of the old HTTP route."""
    try:
        body = json.loads(raw) if raw else None
    except ValueError:
        body = None
    detail: dict[str, Any] = {}
    retry_after = headers.get(HEADER_RETRY_AFTER.lower())
    if retry_after and retry_after.isdigit():
        detail["retry_after_seconds"] = int(retry_after)
    if not isinstance(body, dict):
        text = raw.decode("utf-8", "replace")[:500]
        return CoreError(
            f"HTTP_{status}", text or f"HTTP {status}", status=status, detail=detail or None
        )
    for key in ("trace_id", "request_id", "details", "upstream_error"):
        if body.get(key) is not None:
            detail[key] = body[key]
    code = str(body.get("error_code") or body.get("code") or f"HTTP_{status}")
    if code in RESERVED_ERROR_CODES:
        detail["reserved_code"] = code
        code = f"HTTP_{status}"
    message = body.get("message") or body.get("detail") or f"HTTP {status}"
    retryable = body.get("retryable")
    return CoreError(
        code,
        str(message),
        status=status,
        retryable=retryable if isinstance(retryable, bool) else None,
        detail=detail or None,
    )


def _error_from_frame(data: Mapping[str, Any]) -> CoreError:
    error = data.get("error")
    error = error if isinstance(error, Mapping) else {}
    status = error.get("status_code")
    retryable = error.get("retryable")
    code = str(error.get("code") or error.get("type") or _STREAM_ERROR)
    # Reserved codes never come from a frame; the frame stays in the detail.
    if code in RESERVED_ERROR_CODES:
        code = _STREAM_ERROR
    return CoreError(
        code,
        str(error.get("message") or "stream failed"),
        status=int(status) if isinstance(status, int) else 502,
        retryable=retryable if isinstance(retryable, bool) else None,
        detail={"stream_error": dict(error)},
    )


def _parse_sse_frame(frame: str) -> StreamEvent | None:
    event_name = ""
    data_lines: list[str] = []
    for line in frame.split("\n"):
        if line.startswith("event:"):
            event_name = line[len("event:") :].strip()
        elif line.startswith("data:"):
            data_lines.append(line[len("data:") :].lstrip(" "))
    if not data_lines:
        return None
    payload = "\n".join(data_lines)
    if payload.strip() == _SSE_DONE:
        return None
    try:
        data = json.loads(payload)
    except ValueError:
        data = {"type": event_name or "message", "raw": payload}
    if not isinstance(data, dict):
        data = {"type": event_name or "message", "value": data}
    return StreamEvent(event=event_name or str(data.get("type") or "message"), data=data)


def _denial_error(denial: UpstreamDenial) -> CoreError:
    return CoreError(
        denial.code,
        denial.message,
        status=_DENIAL_STATUS,
        retryable=False,
        detail={_DETAIL_ORIGIN: denial.origin} if denial.origin else None,
    )


def _with_denial(error: CoreError, ledger: DenialLedger) -> CoreError:
    denial = ledger.denial
    if denial is None or error.code not in _TRANSPORT_CODES:
        return error
    return _denial_error(denial)


def _denial_frame(data: Mapping[str, Any], ledger: DenialLedger) -> Mapping[str, Any]:
    """Rewrite an in-stream error frame caused by a host denial."""
    denial = ledger.denial
    error = data.get("error")
    if (
        denial is None
        or not isinstance(error, Mapping)
        or error.get("code") not in _TRANSPORT_CODES
    ):
        return data
    rewritten = {
        **dict(error),
        "code": denial.code,
        "message": denial.message,
        "retryable": False,
        "status_code": _DENIAL_STATUS,
    }
    if denial.origin:
        rewritten[_DETAIL_ORIGIN] = denial.origin
    return {**dict(data), "error": rewritten}


def _deadline_error() -> CoreError:
    return CoreError(ME_CORE_DEADLINE_EXCEEDED, "deadline_ms ran out", status=504, retryable=True)


def _caller_attempt_cap(ctx: CallContext) -> int | None:
    """``ctx.max_upstream_attempts`` checked (§3.5); raised before anything else runs.

    :raises CoreError: :data:`INVALID_CALL_CONTEXT` for anything but a positive integer.
    """
    value = ctx.max_upstream_attempts
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise CoreError(
            INVALID_CALL_CONTEXT,
            "max_upstream_attempts must be a positive integer; nothing was sent",
            status=_INVALID_CALL_CONTEXT_STATUS,
            retryable=False,
        )
    return value


def _attempt_limit_error(cause: CoreError, attempts: UpstreamAttemptCounter) -> CoreError:
    """The failure of a call stopped by its upstream request cap (§3.5).

    The refused request made MH's failover give up with a transport error; the
    cap is what the caller needs to see. The cause's trace ids stay in ``detail``.
    """
    detail = dict(cause.detail or {})
    detail["details"] = {
        "limit": attempts.limit,
        "sent": attempts.count,
        "cause_code": cause.code,
    }
    return CoreError(
        UPSTREAM_ATTEMPT_LIMIT_REACHED,
        f"the call sent its {attempts.limit} upstream requests and was stopped before the next",
        status=_ATTEMPT_LIMIT_STATUS,
        retryable=False,
        detail=detail,
    )


class CoreRuntime:
    """One started core: the LiteRuntime, its app and the in-process call paths."""

    def __init__(
        self,
        *,
        config_path: Path,
        data_dir: Path,
        transport: httpx.AsyncBaseTransport,
        logger: logging.Logger,
    ) -> None:
        self.version = component_version()
        self._config_path = Path(config_path).expanduser().resolve()
        self._data_dir = LiteDataDir(root=Path(data_dir).expanduser().resolve())
        self._transport = transport
        self._logger = logger
        self._lite: LiteRuntime | None = None
        self._app: Any = None
        self._lifespan: contextlib.AbstractAsyncContextManager[None] | None = None
        self._context: contextvars.Context | None = None
        self._db: CoreDatabase | None = None
        _FORWARD.target = logger

    # ----- lifecycle -----

    async def start(self) -> None:
        loop = asyncio.get_running_loop()
        install_client_hook()
        self._context = routed_context(UpstreamRouting(transport=self._transport, loop=loop))
        await asyncio.to_thread(self._data_dir.ensure)
        db = CoreDatabase(self._data_dir.core_db)
        await asyncio.to_thread(db.open)
        self._db = db
        config_store = ConfigStore(self._config_path)
        await asyncio.to_thread(config_store.reload)
        tokens = LiteTokens(
            call_token=secrets.token_urlsafe(_TOKEN_BYTES),
            config_token=secrets.token_urlsafe(_TOKEN_BYTES),
        )
        lite = LiteRuntime(
            data_dir=self._data_dir,
            version=self.version,
            tokens=tokens,
            config_store=config_store,
            broker=HostKeyBroker(),
            db=db,
            usage_store=UsageStore(db, config_store),
            file_storage=LocalObjectStorage(self._data_dir.files_dir),
            file_repository=SqliteUploadedFileRepository(db),
            trust=HostTrust(self._data_dir.trust_file),
            request_shutdown=self._shutdown_requested,
        )
        app = self._context.copy().run(create_lite_app, lite)
        lifespan = app.router.lifespan_context(app)
        await self._in_core(lifespan.__aenter__())
        self._lite, self._app, self._lifespan = lite, app, lifespan

    def _shutdown_requested(self) -> None:
        """``/v1/lite/shutdown``: the sidecar owns the lifecycle; ignored."""
        self._logger.info("stabledge_mh: shutdown route called in-process; ignored")

    def reinit(self) -> None:
        assert self._lite is not None
        self._lite.config_store.reload()

    async def aclose(self) -> None:
        lifespan, self._lifespan = self._lifespan, None
        if lifespan is not None:
            try:
                await self._in_core(lifespan.__aexit__(None, None, None))
            except Exception:  # noqa: BLE001 - closing must finish
                self._logger.exception("stabledge_mh: stopping background tasks failed")
        db, self._db = self._db, None
        if db is not None:
            await asyncio.to_thread(db.close)
        self._lite = None
        self._app = None

    async def _in_core(self, coro: Any) -> Any:
        assert self._context is not None
        task = asyncio.get_running_loop().create_task(coro, context=self._context.copy())
        return await task

    # ----- request plumbing -----

    def _headers(self, method: str, path: str, ctx: CallContext | None) -> dict[str, str]:
        assert self._lite is not None
        tokens = self._lite.tokens
        kind = classify_route(method.upper(), path)
        token = tokens.config_token if kind is RouteClass.CONFIG else tokens.call_token
        headers = {HEADER_AUTHORIZATION: f"Bearer {token}"}
        if ctx is not None:
            if ctx.caller:
                headers[HEADER_USAGE_CONVERSATION_ID] = ctx.caller
            if ctx.purpose:
                headers[HEADER_USAGE_PURPOSE] = ctx.purpose
            if (
                ctx.idempotency_key
                and method.upper() == "POST"
                and path in _IDEMPOTENT_SUBMIT_PATHS
            ):
                headers[IMAGE_JOB_IDEMPOTENCY_HEADER] = ctx.idempotency_key
        return headers

    def _exchange(
        self,
        method: str,
        path: str,
        *,
        ctx: CallContext | None = None,
        json_body: Any = None,
        raw_body: bytes | None = None,
        content_type: str | None = None,
        query: Mapping[str, str] | None = None,
        locale: str | None = None,
        ledger: DenialLedger | None = None,
        pinned: ConfigSnapshot | None = None,
        attempts: UpstreamAttemptCounter | None = None,
    ) -> AsgiExchange:
        if self._app is None or self._context is None or self._lite is None:
            from stabledge_mh.lite.component.api import _not_ready

            raise _not_ready()
        # Only ``messages`` passes ``pinned`` / ``attempts``; every other call refuses the fields.
        if ctx is not None and (
            (ctx.expected_config_revision and pinned is None)
            or (ctx.max_upstream_attempts is not None and attempts is None)
        ):
            raise CoreError(
                CONFIG_REVISION_UNSUPPORTED,
                "expected_config_revision and max_upstream_attempts are only accepted by "
                "messages (non-streaming)",
                status=400,
                retryable=False,
            )
        headers = self._headers(method, path, ctx)
        body = b""
        if raw_body is not None:
            body = raw_body
            if content_type:
                headers[_HEADER_CONTENT_TYPE] = content_type
        elif json_body is not None:
            body = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
            headers[_HEADER_CONTENT_TYPE] = _JSON
        if locale:
            headers[_HEADER_ACCEPT_LANGUAGE] = locale
        state: dict[str, Any] = {}
        if ctx is not None and ctx.trace_id:
            state["trace_id"] = ctx.trace_id
        if ctx is not None and ctx.request_id:
            state["request_id"] = ctx.request_id
        request = AsgiRequest(method, path, query, headers, body, state)
        context = self._context.copy()
        if ledger is not None:
            context.run(bind_ledger, ledger)
        # Upstream requests of this call, written into its usage rows
        # (§3.5: and refused past the call's cap, when it has one).
        context.run(bind_attempt_counter, attempts or UpstreamAttemptCounter())
        if pinned is not None:
            # The whole call (its tasks copy this context) sees this snapshot.
            context.run(pin_snapshot, self._lite.config_store, pinned)
        return AsgiExchange(self._app, request, context)

    def _checked_snapshot(self, ctx: CallContext) -> ConfigSnapshot | None:
        """The snapshot to pin, or ``None`` when ``ctx`` asks for no check.

        :raises CoreError: :data:`CONFIG_REVISION_MISMATCH` with
            ``precondition_failed=True``; raised here, in-process, never parsed
            from a response.
        """
        expected = ctx.expected_config_revision
        if not expected:
            return None
        if self._lite is None:
            from stabledge_mh.lite.component.api import _not_ready

            raise _not_ready()
        snapshot = self._lite.config_store.snapshot()
        if expected != snapshot.active_revision:
            raise CoreError(
                CONFIG_REVISION_MISMATCH,
                "the active config revision is not the expected one; nothing was sent",
                status=409,
                retryable=False,
                detail={
                    "details": {
                        "active_revision": snapshot.active_revision,
                        "expected_revision": expected[:100],
                    }
                },
                precondition_failed=True,
            )
        return snapshot

    @staticmethod
    def _deadline(ctx: CallContext | None) -> float | None:
        if ctx is None or ctx.deadline_ms is None:
            return None
        return asyncio.get_running_loop().time() + max(ctx.deadline_ms, 0) / 1000

    async def _call(
        self,
        method: str,
        path: str,
        *,
        ctx: CallContext | None = None,
        ledger: DenialLedger | None = None,
        **kwargs: Any,
    ) -> tuple[int, dict[str, str], bytes]:
        exchange = self._exchange(method, path, ctx=ctx, ledger=ledger, **kwargs)
        deadline = self._deadline(ctx)
        try:
            remaining = None if deadline is None else deadline - asyncio.get_running_loop().time()
            await asyncio.wait_for(exchange.start(), remaining)
            raw = await exchange.read(deadline)
        except TimeoutError as exc:
            raise _deadline_error() from exc
        except CoreCallFailedError as exc:
            raise CoreError(ME_CORE_CALL_FAILED, str(exc), status=500) from exc
        finally:
            await exchange.aclose()
        return exchange.status, exchange.headers, raw

    async def _call_json(
        self, method: str, path: str, *, ctx: CallContext | None = None, **kwargs: Any
    ) -> dict[str, Any]:
        ledger = DenialLedger()
        status, headers, raw = await self._call(method, path, ctx=ctx, ledger=ledger, **kwargs)
        if status >= _HTTP_ERROR_MIN:
            raise _with_denial(_error_from_body(status, headers, raw), ledger)
        try:
            body = json.loads(raw) if raw else {}
        except ValueError as exc:
            raise CoreError(ME_CORE_BAD_RESPONSE, "the core answered with non-JSON") from exc
        if not isinstance(body, dict):
            raise CoreError(ME_CORE_BAD_RESPONSE, "the core answered with a non-object JSON")
        return body

    # ----- configuration -----

    async def config_request(
        self,
        method: str,
        path: str,
        *,
        body: Any,
        query: Mapping[str, str] | None,
        locale: str | None,
    ) -> tuple[int, Any]:
        ledger = DenialLedger()
        status, _, raw = await self._call(
            method, path, json_body=body, query=query, locale=locale, ledger=ledger
        )
        denial = ledger.denial
        if denial is not None and status >= _HTTP_ERROR_MIN:
            # Same envelope as the routes' own errors (error_code / message / retryable / details).
            envelope: dict[str, Any] = {
                "error_code": denial.code,
                "message": denial.message,
                "retryable": False,
            }
            if denial.origin:
                envelope["details"] = {_DETAIL_ORIGIN: denial.origin}
            return _DENIAL_STATUS, envelope
        if not raw:
            return status, None
        try:
            return status, json.loads(raw)
        except ValueError:
            return status, raw.decode("utf-8", "replace")

    # ----- chat -----

    def public_models(self) -> list[dict[str, Any]]:
        if self._lite is None:
            return []
        items = public_models_body(self._lite.config_store.current).get("items") or []
        return [dict(item) for item in items]

    async def messages(self, body: Mapping[str, Any], ctx: CallContext) -> dict[str, Any]:
        payload = {**dict(body), "stream": False}
        cap = _caller_attempt_cap(ctx)
        pinned = self._checked_snapshot(ctx)
        attempts = UpstreamAttemptCounter(self._attempt_limit(payload, cap, pinned))
        try:
            return await self._call_json(
                "POST",
                _MESSAGES_PATH,
                ctx=ctx,
                json_body=payload,
                pinned=pinned,
                attempts=attempts,
            )
        except CoreError as exc:
            if not attempts.limit_reached:
                raise
            raise _attempt_limit_error(exc, attempts) from exc

    def _attempt_limit(
        self, payload: Mapping[str, Any], cap: int | None, pinned: ConfigSnapshot | None
    ) -> int | None:
        """§3.5: the most upstream requests this messages call may send (``None``: no cap).

        Only a call that opted in (``expected_config_revision`` or
        ``max_upstream_attempts``) is capped: ``min(caller cap, bound computed
        from the pinned snapshot, else the live one)``. Calls without either
        behave as before.

        :raises CoreError: :data:`UPSTREAM_ATTEMPTS_UNBOUNDED` when the call is
            pinned and the model exists but has no bound (nothing is sent).
        """
        if pinned is None and cap is None:
            return None
        if self._lite is None:
            from stabledge_mh.lite.component.api import _not_ready

            raise _not_ready()
        config = (pinned or self._lite.config_store.snapshot()).config
        raw_model = payload.get("model")
        model_id = raw_model if isinstance(raw_model, str) else None
        # An unknown model fails in the app without sending; no bound to compute.
        known = model_id is not None and config.model(model_id) is not None
        bound = (
            model_max_upstream_attempts(config, model_id, self._lite.text_adapter_router)
            if known and model_id is not None
            else None
        )
        if pinned is not None and known and bound is None:
            raise CoreError(
                UPSTREAM_ATTEMPTS_UNBOUNDED,
                "the model has no upstream request bound under the expected revision; "
                "nothing was sent",
                status=_UNBOUNDED_STATUS,
                retryable=False,
                detail={
                    "details": {"model_id": model_id, "active_revision": pinned.active_revision}
                },
            )
        limits = [value for value in (cap, bound) if value is not None]
        return min(limits) if limits else None

    async def messages_stream(
        self, body: Mapping[str, Any], ctx: CallContext
    ) -> AsyncIterator[StreamEvent]:
        payload = {**dict(body), "stream": True}
        ledger = DenialLedger()
        exchange = self._exchange("POST", _MESSAGES_PATH, ctx=ctx, json_body=payload, ledger=ledger)
        deadline = self._deadline(ctx)
        loop = asyncio.get_running_loop()
        first = True
        try:
            try:
                remaining = None if deadline is None else deadline - loop.time()
                await asyncio.wait_for(exchange.start(), remaining)
            except TimeoutError as exc:
                raise _deadline_error() from exc
            except CoreCallFailedError as exc:
                raise CoreError(ME_CORE_CALL_FAILED, str(exc), status=500) from exc
            if exchange.status >= _HTTP_ERROR_MIN:
                try:
                    raw = await exchange.read(deadline)
                except TimeoutError as exc:
                    raise _deadline_error() from exc
                raise _with_denial(_error_from_body(exchange.status, exchange.headers, raw), ledger)
            buffer = ""
            try:
                async for chunk in exchange.chunks(deadline):
                    buffer += chunk.decode("utf-8", "replace").replace("\r\n", "\n")
                    while "\n\n" in buffer:
                        frame, buffer = buffer.split("\n\n", 1)
                        event = _parse_sse_frame(frame)
                        if event is None:
                            continue
                        if event.data.get("type") == _EVENT_ERROR:
                            if first:
                                raise _with_denial(_error_from_frame(event.data), ledger)
                            event = StreamEvent(
                                event.event, dict(_denial_frame(event.data, ledger))
                            )
                        first = False
                        yield event
                tail = _parse_sse_frame(buffer.strip("\n")) if buffer.strip() else None
                if tail is not None:
                    if tail.data.get("type") == _EVENT_ERROR:
                        if first:
                            raise _with_denial(_error_from_frame(tail.data), ledger)
                        tail = StreamEvent(tail.event, dict(_denial_frame(tail.data, ledger)))
                    yield tail
            except TimeoutError as exc:
                if first:
                    raise _deadline_error() from exc
                yield StreamEvent(
                    event=_EVENT_ERROR,
                    data={
                        "type": _EVENT_ERROR,
                        "error": {
                            "type": "timeout_error",
                            "code": ME_CORE_DEADLINE_EXCEEDED,
                            "message": "deadline_ms ran out",
                            "retryable": True,
                        },
                    },
                )
        finally:
            await exchange.aclose()

    # ----- image / video -----

    async def image_submit(self, body: Mapping[str, Any], ctx: CallContext) -> dict[str, Any]:
        """``data:image`` references become local reference files before the task exists."""
        payload = dict(body)
        images = payload.get(_IMAGE_URLS)
        stored: list[str] = []
        inliner: ReferenceInliner | None = None
        if isinstance(images, list) and any(
            isinstance(i, str) and is_data_image(i) for i in images
        ):
            lite = self._require_lite()
            inliner = ReferenceInliner(lite.file_repository, lite.file_storage)
            try:
                payload[_IMAGE_URLS], stored = await inliner.store_data_images(
                    [str(i) for i in images],
                    request_id=ctx.request_id or None,
                    trace_id=ctx.trace_id or None,
                )
            except LiteHttpError as exc:
                raise CoreError(
                    exc.error_code,
                    exc.message,
                    status=exc.status_code,
                    retryable=False,
                    detail={"details": exc.details} if exc.details else None,
                ) from exc
        path = IMAGE_EDITS_PATH if payload.get(_IMAGE_URLS) else IMAGE_GENERATIONS_PATH
        try:
            submitted = await self._call_json("POST", path, ctx=ctx, json_body=payload)
        except BaseException:
            if inliner is not None and stored:
                await inliner.discard(stored)
            raise
        if inliner is not None and stored and submitted.get("deduped") is True:
            await inliner.discard(stored)  # the replayed task keeps its own references
        return submitted

    async def image_task(self, task_id: str) -> dict[str, Any]:
        """Task detail plus ``retryable`` (failed tasks) and ``file_id`` / ``mime`` per image."""
        path = IMAGE_TASK_DETAIL_PATH.format(task_id=quote(task_id, safe=""))
        task = await self._call_json("GET", path)
        if task.get("status") == _TASK_STATUS_FAILED:
            task["retryable"] = task.get("error_code") in _RETRYABLE_TASK_CODES
        result = task.get("result")
        images = result.get("images") if isinstance(result, dict) else None
        if isinstance(images, list):
            lite = self._require_lite()
            for item in images:
                url = item.get("url") if isinstance(item, dict) else None
                file_id = local_file_id(url) if isinstance(url, str) else None
                if file_id is None:
                    continue
                item["file_id"] = file_id
                stored_file = await lite.file_repository.get(file_id)
                item["mime"] = stored_file.content_type if stored_file is not None else None
        return task

    async def image_cancel(self, task_id: str) -> dict[str, Any]:
        path = IMAGE_TASK_CANCEL_PATH.format(task_id=quote(task_id, safe=""))
        return await self._call_json("POST", path)

    async def video_submit(self, body: Mapping[str, Any], ctx: CallContext) -> dict[str, Any]:
        return await self._call_json("POST", VIDEO_GENERATIONS_PATH, ctx=ctx, json_body=dict(body))

    async def video_task(self, task_id: str) -> dict[str, Any]:
        path = VIDEO_GENERATION_TASK_PATH.format(task_id=quote(task_id, safe=""))
        return await self._call_json("GET", path)

    async def video_cancel(self, task_id: str) -> dict[str, Any]:
        path = VIDEO_TASK_CANCEL_PATH.format(task_id=quote(task_id, safe=""))
        return await self._call_json("POST", path)

    def _require_lite(self) -> LiteRuntime:
        lite = self._lite
        if lite is None:
            from stabledge_mh.lite.component.api import _not_ready

            raise _not_ready()
        return lite

    def media_file(self, file_id: str) -> Path:
        lite = self._require_lite()
        row = lite.db.call(
            lambda conn: conn.execute(
                "SELECT rel_path FROM uploaded_file WHERE id = ?", (file_id,)
            ).fetchone()
        )
        if row is None:
            raise CoreError(LITE_FILE_NOT_FOUND, "file not found", status=404, retryable=False)
        try:
            path = lite.file_storage.path_for(str(row["rel_path"]))
        except UnsafeObjectKeyError as exc:
            raise CoreError(LITE_FILE_NOT_FOUND, "file not found", status=404) from exc
        if not path.is_file():
            raise CoreError(
                LITE_FILE_NOT_FOUND, "file content is gone", status=404, retryable=False
            )
        return path

    # ----- speech recognition -----

    async def transcribe(
        self,
        audio: Path | AsyncIterator[bytes],
        *,
        filename: str,
        options: Mapping[str, Any],
        ctx: CallContext,
    ) -> dict[str, Any]:
        fields = dict(options)
        mode = str(fields.pop(_ASR_MODE_OPTION, "text") or "text")
        route = _ASR_MODE_ROUTES.get(mode)
        if route is None:
            raise CoreError(
                "ASR_MODE_UNKNOWN",
                f"unknown transcription mode {mode!r}",
                status=400,
                retryable=False,
            )
        if isinstance(audio, Path):
            content = await asyncio.to_thread(audio.read_bytes)
        else:
            content = b"".join([chunk async for chunk in audio])
        form = {
            name: ("true" if value else "false") if isinstance(value, bool) else str(value)
            for name, value in fields.items()
            if value is not None
        }
        # Encodes the multipart body only; an httpx.Request opens no connection.
        encoded = httpx.Request(
            "POST",
            "http://stabledge-mh.local/",
            data=form,
            files={_ASR_FILE_FIELD: (filename, content)},
        )
        raw = encoded.read()
        return await self._call_json(
            "POST",
            _ASR_PREFIX + route,
            ctx=ctx,
            raw_body=raw,
            content_type=encoded.headers[_HEADER_CONTENT_TYPE],
        )

    async def asr_models(self) -> list[dict[str, Any]]:
        body = await self._call_json("GET", _ASR_PREFIX + ASR_MODELS_ROUTE)
        models = body.get("models") or []
        return [dict(item) for item in models if isinstance(item, Mapping)]


__all__ = ["CoreRuntime", "component_version", "start_failure"]
