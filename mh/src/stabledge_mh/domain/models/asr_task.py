"""Domain models for asynchronous ASR (speech recognition) tasks."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Protocol, TypeAlias

from stabledge_mh.config.asr_constants import ASR_DEFAULT_MODEL_ID
from stabledge_mh.domain.enums.asr_task_status_enum import AsrTaskStatusEnum
from stabledge_mh.domain.enums.asr_task_type_enum import AsrTaskTypeEnum
from stabledge_mh.domain.enums.asr_unpriced_reason_enum import AsrUnpricedReasonEnum


class AsrAudioUpload(Protocol):
    """Readable uploaded audio (structurally satisfied by FastAPI ``UploadFile``)."""

    filename: str | None

    async def read(self, size: int = -1) -> bytes:
        """Read up to ``size`` bytes; empty bytes means end of file."""
        ...

    async def close(self) -> None:
        """Release the underlying upload handle."""
        ...


@dataclass(frozen=True, slots=True)
class AsrRecognitionOptions:
    """Recognition parameters forwarded to the FunASR ``generate`` call."""

    language: str
    batch_size_s: int
    merge_length_s: int
    merge_vad: bool
    use_itn: bool


@dataclass(frozen=True, slots=True)
class AsrSentence:
    """One timestamped sentence of a ``text-spk-time`` result.

    ``start`` / ``end`` are the upstream display strings, kept for callers that
    mirror the original FunASR service. ``start_ms`` / ``end_ms`` are the exact
    times in whole milliseconds, filled by each provider's parser; ``None`` when
    the upstream time is missing or unreadable, and for results stored before
    they existed.
    """

    index: int
    speaker: str | None
    text: str
    start: str | None
    end: str | None
    start_ms: int | None = None
    end_ms: int | None = None


@dataclass(frozen=True, slots=True)
class AsrTextResult:
    """Result of a ``text`` task."""

    text: str
    audio_path: str


@dataclass(frozen=True, slots=True)
class AsrDialogueResult:
    """Result of a ``text-spk`` task (``SPK<n>：<text>`` lines)."""

    dialogue: tuple[str, ...]
    audio_path: str


@dataclass(frozen=True, slots=True)
class AsrSentencesResult:
    """Result of a ``text-spk-time`` task."""

    sentences: tuple[AsrSentence, ...]
    audio_path: str


AsrTaskResult: TypeAlias = AsrTextResult | AsrDialogueResult | AsrSentencesResult


@dataclass(frozen=True, slots=True)
class AsrTaskPricing:
    """List price of one completed task and the amount actually charged (migration 117).

    While the bound rule's ``charge_enabled`` switch is off (the default,
    migration 124) the task is ``waived``: ``amount`` is ``0`` whatever
    ``list_amount`` says (``waived_reason`` ``asr_free_period``). With the
    switch on ``amount`` equals ``list_amount`` and ``waived`` is ``False``.
    Either way model-hub only records the amount; nothing is deducted here.

    :ivar amount: charged amount in major currency units (``0`` while waived).
    :ivar waived: the charge is waived; ``waived_reason`` says why.
    :ivar list_amount: price of the bound rule for this usage, rounded to 8
        decimals; ``None`` when not priced (``unpriced_reason`` says why).
    :ivar currency: currency of ``list_amount``; ``None`` when not priced.
    :ivar pricing_mode: ``pricing.pricing_mode`` of the bound rule, if any.
    :ivar unit_price: ``price_per_second`` / ``price_per_request`` used.
    :ivar price_per_hour: ``per_second`` rules only: ``price_per_second x
        3600`` rounded to 2 places, the price ``list_amount`` is computed from.
    """

    amount: Decimal
    waived: bool
    waived_reason: str | None = None
    list_amount: Decimal | None = None
    currency: str | None = None
    pricing_mode: str | None = None
    unit_price: Decimal | None = None
    price_per_hour: Decimal | None = None
    pricing_id: int | None = None
    pricing_uuid: str | None = None
    plan_code: str | None = None
    catalog_uuid: str | None = None
    unpriced_reason: AsrUnpricedReasonEnum | None = None


@dataclass(frozen=True, slots=True)
class AsrTaskUsage:
    """What one completed task used and what it is priced at (migration 117).

    :ivar audio_seconds: billable audio length; ``None`` when unreadable.
    :ivar audio_seconds_source: how ``audio_seconds`` was measured
        (``ASR_AUDIO_SECONDS_SOURCE_GATEWAY_PROBE``); ``None`` when unknown.
    :ivar provider_model: upstream model name of the task's model.
    :ivar reused_from_task_id: the task whose result was taken;
        ``None`` when the upstream recognized this task itself.
    """

    audio_seconds: float | None
    audio_seconds_source: str | None
    provider_model: str
    pricing: AsrTaskPricing
    reused_from_task_id: str | None = None


def format_task_time(value: datetime) -> str:
    """Aware instant -> the original naive local ISO text of ``created_at``.

    Same shape as ``datetime.now().isoformat()`` in the original service.
    """
    return value.astimezone().replace(tzinfo=None).isoformat()


def parse_task_time(text: str) -> datetime:
    """Naive local ISO text (:func:`format_task_time`) -> aware instant."""
    return datetime.fromisoformat(text).astimezone()


@dataclass(slots=True)
class AsrTask:
    """One ASR task record.

    ``created_at`` / ``updated_at`` are local-time ISO strings, matching the
    original service. Identity and trace fields are internal only.
    ``model_id`` / ``provider`` record the model chosen at submit time
    (migration 115; rows created before it read back as ``funasr``).
    ``reuse_key`` (migration 116, internal) identifies identical submissions
    whose completed result may be reused; ``None`` never matches.
    ``usage`` (migration 117) is set on tasks completed since then.
    """

    task_id: str
    task_type: AsrTaskTypeEnum
    status: AsrTaskStatusEnum
    created_at: str
    user_uuid: str
    company_uuid: str
    caller_service: str
    trace_id: str
    request_id: str
    updated_at: str | None = None
    result: AsrTaskResult | None = None
    error: str | None = None
    model_id: str = ASR_DEFAULT_MODEL_ID
    provider: str = ASR_DEFAULT_MODEL_ID
    reuse_key: str | None = None
    usage: AsrTaskUsage | None = None


@dataclass(frozen=True, slots=True)
class AsrTaskOutcome:
    """Terminal write of a worker: ``completed`` with a result, or ``failed``.

    ``usage`` is set on ``completed`` outcomes only; failed tasks record none.
    """

    status: AsrTaskStatusEnum
    result: AsrTaskResult | None = None
    error_code: str | None = None
    error_message: str | None = None
    audio_seconds: float | None = None
    usage: AsrTaskUsage | None = None


@dataclass(frozen=True, slots=True)
class AsrTaskStats:
    """Per-status counters returned by the task list API."""

    pending: int = 0
    processing: int = 0
    completed: int = 0
    failed: int = 0


@dataclass(frozen=True, slots=True)
class AsrTaskListing:
    """Filtered, sorted and truncated task list."""

    tasks: tuple[AsrTask, ...]
    stats: AsrTaskStats
    max_workers: int


@dataclass(frozen=True, slots=True)
class AsrServiceStatus:
    """Upstream FunASR service liveness (``/is_running`` payload)."""

    status: str
    model_loaded: bool
    model: str
    device: str


__all__ = [
    "AsrAudioUpload",
    "AsrDialogueResult",
    "AsrRecognitionOptions",
    "AsrSentence",
    "AsrSentencesResult",
    "AsrServiceStatus",
    "AsrTask",
    "AsrTaskListing",
    "AsrTaskOutcome",
    "AsrTaskPricing",
    "AsrTaskResult",
    "AsrTaskStats",
    "AsrTaskUsage",
    "AsrTextResult",
    "format_task_time",
    "parse_task_time",
]
