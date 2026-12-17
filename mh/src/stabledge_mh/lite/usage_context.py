"""Per-request usage attribution, set by the guard middleware (§3.5).

The application services call ``create_record`` deep inside the request
(or inside a streaming generator); they do not know the endpoint, the
conversation id or the purpose header. The guard stores them here before
calling the app, and the usage repository reads them back.
"""

from __future__ import annotations

import threading
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timezone
from time import perf_counter

from stabledge_mh.config.asr_constants import (
    ASR_MAX_AUDIO_SIZE_BYTES,
    ASR_TEXT_ROUTE,
    ASR_TEXT_SPK_ROUTE,
    ASR_TEXT_SPK_TIME_ROUTE,
    ASR_UPLOAD_FORM_OVERHEAD_BYTES,
)
from stabledge_mh.config.constants import (
    IMAGE_EDITS_ROUTE,
    IMAGE_GENERATIONS_ROUTE,
    VIDEO_GENERATIONS_ROUTE,
)
from stabledge_mh.lite.constants import MODALITY_IMAGE, MODALITY_LLM, MODALITY_VIDEO, MODALITY_VOICE

USAGE_ENDPOINT_ASR = "asr"
USAGE_ENDPOINT_MESSAGES = "messages"

# Path -> (endpoint, modality) for the usage ledger (§3.5 field table).
USAGE_ENDPOINTS: dict[str, tuple[str, str]] = {
    "/v1/messages": (USAGE_ENDPOINT_MESSAGES, MODALITY_LLM),
    "/v1/chat/completions": ("chat_completions", MODALITY_LLM),
    "/v1/responses": ("responses", MODALITY_LLM),
    # Task submits: the body is JSON (references are files or URLs), so the guard
    # buffers it as for LLM calls; refused submits get a failure row, accepted
    # tasks write theirs when they finish (§11.4 eight).
    f"/v1{IMAGE_GENERATIONS_ROUTE}": ("image_generation", MODALITY_IMAGE),
    f"/v1{IMAGE_EDITS_ROUTE}": ("image_edit", MODALITY_IMAGE),
    f"/v1{VIDEO_GENERATIONS_ROUTE}": ("video_generation", MODALITY_VIDEO),
}

# Multipart upload routes: the guard binds attribution but never buffers the
# body (the route streams it to disk). Their ledger rows are written when the
# task finishes, so the guard records no failure rows for them either.
UPLOAD_USAGE_ENDPOINTS: dict[str, tuple[str, str]] = {
    f"/v1{route}": (USAGE_ENDPOINT_ASR, MODALITY_VOICE)
    for route in (ASR_TEXT_ROUTE, ASR_TEXT_SPK_ROUTE, ASR_TEXT_SPK_TIME_ROUTE)
}

# Largest audio file of a speech submit (``max_upload_bytes`` of ``GET /v1/asr/models``)
# and the body limit of the upload routes (audio plus the other form fields).
ASR_MAX_UPLOAD_BYTES = ASR_MAX_AUDIO_SIZE_BYTES
UPLOAD_BODY_LIMIT_BYTES = ASR_MAX_AUDIO_SIZE_BYTES + ASR_UPLOAD_FORM_OVERHEAD_BYTES


@dataclass(slots=True)
class UsageRequestContext:
    endpoint: str
    modality: str
    conversation_id: str | None
    purpose: str | None
    started_at: float = field(default_factory=perf_counter)
    # Wall clock at request start: off-peak price bands are judged on it.
    started_wall: datetime = field(default_factory=lambda: datetime.now(timezone.utc))
    recorded: bool = False

    def elapsed_ms(self) -> int:
        return int((perf_counter() - self.started_at) * 1000)


_current: ContextVar[UsageRequestContext | None] = ContextVar("lite_usage_context", default=None)


def current_usage_context() -> UsageRequestContext | None:
    return _current.get()


def bind_usage_context(context: UsageRequestContext | None) -> object:
    return _current.set(context)


def reset_usage_context(token: object) -> None:
    _current.reset(token)  # type: ignore[arg-type]


class UpstreamAttemptCounter:
    """Upstream HTTP requests sent so far by one call, optionally capped.

    Counted where the request is handed to the transport, so SDK retries, key
    switches and compatibility resends are all included; requests refused
    before sending are not. Shared by the call's tasks and threads.

    :param limit: most requests the call may send (``None``: no cap). The
        request past it is refused before sending (:meth:`try_add`).
    """

    def __init__(self, limit: int | None = None) -> None:
        self._lock = threading.Lock()
        self._count = 0
        self._limit = limit
        self._refused = 0

    def add(self) -> None:
        with self._lock:
            self._count += 1

    def try_add(self) -> bool:
        """Count one request about to be sent; ``False`` (not counted) once the cap is used up."""
        with self._lock:
            if self._limit is not None and self._count >= self._limit:
                self._refused += 1
                return False
            self._count += 1
            return True

    @property
    def count(self) -> int:
        return self._count

    @property
    def limit(self) -> int | None:
        return self._limit

    @property
    def limit_reached(self) -> bool:
        """At least one request was refused because the cap was used up."""
        return self._refused > 0


_attempts: ContextVar[UpstreamAttemptCounter | None] = ContextVar(
    "lite_upstream_attempts", default=None
)


def current_attempt_counter() -> UpstreamAttemptCounter | None:
    return _attempts.get()


def bind_attempt_counter(counter: UpstreamAttemptCounter) -> None:
    """Set ``counter`` in the current context (run it inside a call's context copy)."""
    _attempts.set(counter)


__all__ = [
    "ASR_MAX_UPLOAD_BYTES",
    "UPLOAD_BODY_LIMIT_BYTES",
    "UPLOAD_USAGE_ENDPOINTS",
    "USAGE_ENDPOINTS",
    "USAGE_ENDPOINT_ASR",
    "USAGE_ENDPOINT_MESSAGES",
    "UpstreamAttemptCounter",
    "UsageRequestContext",
    "bind_attempt_counter",
    "bind_usage_context",
    "current_attempt_counter",
    "current_usage_context",
    "reset_usage_context",
]
