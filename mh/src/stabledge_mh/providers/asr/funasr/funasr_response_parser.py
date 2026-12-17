"""Parse FunASR service JSON payloads into ASR domain results.

The upstream (``funasr_api.py``) already formats results exactly like the
original async service; this module type-checks the payload and swaps
``audio_path`` for the gateway-side local path (original async behaviour).

One upstream slip is undone here: ``text-spk-time`` sentences ending within the first second come
back with their milliseconds printed as seconds (0.69 s as ``011:30.00``).

Sentence times also come out as whole milliseconds (``start_ms`` /
``end_ms``, 10 ms precision as printed); the upstream strings stay as sent
(after the repair) for callers mirroring the original service.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import replace
from typing import Any

from stabledge_mh.config.asr_constants import FUNASR_MISSCALED_TIME_MAX_MS
from stabledge_mh.domain.enums.asr_task_type_enum import AsrTaskTypeEnum
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.asr_task import (
    AsrDialogueResult,
    AsrSentence,
    AsrSentencesResult,
    AsrServiceStatus,
    AsrTaskResult,
    AsrTextResult,
)

# ``MMM:SS.ss`` as printed by the upstream (``000:01.05``).
_TIME_PATTERN = re.compile(r"(\d+):(\d{2})\.(\d{2})")
_CENTIS_PER_SECOND = 100
_CENTIS_PER_MINUTE = 60 * _CENTIS_PER_SECOND
_MS_PER_CENTI = 10


def _malformed(field: str) -> ProviderException:
    return ProviderException(
        message=f"FunASR 服务响应格式异常: 字段 {field} 缺失或类型错误",
        code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
    )


def _require(payload: dict[str, Any], field: str, expected: type) -> Any:
    value = payload.get(field)
    if not isinstance(value, expected):
        raise _malformed(field)
    return value


def _optional_str(payload: dict[str, Any], field: str) -> str | None:
    value = payload.get(field)
    if value is not None and not isinstance(value, str):
        raise _malformed(field)
    return value


def _parse_sentence(item: Any) -> AsrSentence:
    if not isinstance(item, dict):
        raise _malformed("sentences[]")
    start = _optional_str(item, "start")
    end = _optional_str(item, "end")
    return AsrSentence(
        index=_require(item, "index", int),
        speaker=_optional_str(item, "speaker"),
        text=_require(item, "text", str),
        start=start,
        end=end,
        start_ms=_milliseconds(start),
        end_ms=_milliseconds(end),
    )


def _parse_text(payload: dict[str, Any], audio_path: str) -> AsrTaskResult:
    return AsrTextResult(text=_require(payload, "text", str), audio_path=audio_path)


def _parse_dialogue(payload: dict[str, Any], audio_path: str) -> AsrTaskResult:
    lines = _require(payload, "dialogue", list)
    if not all(isinstance(line, str) for line in lines):
        raise _malformed("dialogue[]")
    return AsrDialogueResult(dialogue=tuple(lines), audio_path=audio_path)


def _centiseconds(value: str | None) -> int | None:
    """``000:01.05`` -> ``105``; ``None`` for any other shape."""
    match = _TIME_PATTERN.fullmatch(value or "")
    if match is None:
        return None
    minutes, seconds, centis = (int(group) for group in match.groups())
    return minutes * _CENTIS_PER_MINUTE + seconds * _CENTIS_PER_SECOND + centis


def _milliseconds(value: str | None) -> int | None:
    """``000:01.05`` -> ``1050``; ``None`` for any other shape."""
    centis = _centiseconds(value)
    return None if centis is None else centis * _MS_PER_CENTI


def _time_of_ms(milliseconds: int) -> str:
    """``690`` -> ``000:00.69`` (the upstream's own format, rounded to 10 ms)."""
    centis = (milliseconds + _MS_PER_CENTI // 2) // _MS_PER_CENTI
    minutes, rest = divmod(centis, _CENTIS_PER_MINUTE)
    seconds, hundredths = divmod(rest, _CENTIS_PER_SECOND)
    return f"{minutes:03d}:{seconds:02d}.{hundredths:02d}"


def _misscaled_span(sentence: AsrSentence) -> tuple[int, int] | None:
    """``(start_ms, end_ms)`` when the times may be milliseconds printed as seconds.

    Such times are whole seconds and end at most ``FUNASR_MISSCALED_TIME_MAX_MS``.
    """
    start = _centiseconds(sentence.start)
    end = _centiseconds(sentence.end)
    if start is None or end is None or start % _CENTIS_PER_SECOND or end % _CENTIS_PER_SECOND:
        return None
    start_ms, end_ms = start // _CENTIS_PER_SECOND, end // _CENTIS_PER_SECOND
    return (start_ms, end_ms) if start_ms <= end_ms <= FUNASR_MISSCALED_TIME_MAX_MS else None


def _leading_spans(sentences: tuple[AsrSentence, ...]) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    for sentence in sentences:
        span = _misscaled_span(sentence)
        if span is None:
            break
        spans.append(span)
    return spans


def _repair_misscaled_times(sentences: tuple[AsrSentence, ...]) -> tuple[AsrSentence, ...]:
    """Convert the leading sentences whose times are milliseconds printed as seconds.

    Only sentences ending within the first second are affected, so they lead
    the chronological list. A leading candidate is converted when its printed
    end lies after the start of the first sentence that is not a candidate (a
    correct sentence never ends after the next one starts). Without such a
    sentence the cases cannot be told apart and the times are kept as sent.
    """
    spans = _leading_spans(sentences)
    if len(spans) == len(sentences):
        return sentences
    reference = _centiseconds(sentences[len(spans)].start)
    if reference is None:
        return sentences
    repaired: list[AsrSentence] = []
    for sentence, (start_ms, end_ms) in zip(sentences, spans):
        if end_ms * _CENTIS_PER_SECOND <= reference:
            break
        repaired.append(
            replace(
                sentence,
                start=_time_of_ms(start_ms),
                end=_time_of_ms(end_ms),
                start_ms=start_ms,
                end_ms=end_ms,
            )
        )
    return (*repaired, *sentences[len(repaired) :])


def _parse_sentences(payload: dict[str, Any], audio_path: str) -> AsrTaskResult:
    items = _require(payload, "sentences", list)
    sentences = _repair_misscaled_times(tuple(_parse_sentence(item) for item in items))
    return AsrSentencesResult(sentences=sentences, audio_path=audio_path)


_RESULT_PARSERS: dict[AsrTaskTypeEnum, Callable[[dict[str, Any], str], AsrTaskResult]] = {
    AsrTaskTypeEnum.TEXT: _parse_text,
    AsrTaskTypeEnum.TEXT_SPK: _parse_dialogue,
    AsrTaskTypeEnum.TEXT_SPK_TIME: _parse_sentences,
}


def parse_recognition_result(
    task_type: AsrTaskTypeEnum,
    payload: dict[str, Any],
    *,
    audio_path: str,
) -> AsrTaskResult:
    """Build the task result for ``task_type`` from an upstream payload.

    :param task_type: recognition kind that selected the upstream route.
    :param payload: decoded upstream JSON object.
    :param audio_path: gateway-side saved audio path reported to callers.
    :raises ProviderException: payload does not match the upstream contract.
    """
    return _RESULT_PARSERS[task_type](payload, audio_path)


def parse_service_status(payload: dict[str, Any]) -> AsrServiceStatus:
    """Build :class:`AsrServiceStatus` from the upstream ``/is_running`` payload."""
    return AsrServiceStatus(
        status=_require(payload, "status", str),
        model_loaded=_require(payload, "model_loaded", bool),
        model=_require(payload, "model", str),
        device=_require(payload, "device", str),
    )


__all__ = ["parse_recognition_result", "parse_service_status"]
