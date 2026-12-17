"""Read the transcript out of an OpenAI-compatible ``/audio/transcriptions`` answer.

``{"text": ...}`` is the documented shape (vLLM, 智谱 API reference). 智谱's
model page also shows a ``chat.completion``-like example, so
``choices[0].message.content`` is accepted as a fallback until the live
check settles it. An empty
transcript is a valid answer (silence), as for FunASR.

Qwen3-ASR served by vLLM prefixes every ~30 s chunk it transcribes with
``language <Name><asr_text>`` (live check 2026-11-06);
every such marker is removed, wherever it sits. Other engines never emit it,
so their text passes through unchanged.

``verbose_json`` answers may carry ``segments`` with times in seconds;
:func:`parse_transcription_segments` turns them into sentences with whole
millisecond times. No model declares a sentence result yet, so nothing calls
it on a live route; enabling one is a YAML change.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from stabledge_mh.config.asr_constants import ASR_MS_PER_SECOND, OPENAI_ASR_MALFORMED_MESSAGE
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.asr_task import AsrSentence

# ``language Chinese<asr_text>``; any language name (``None`` included) matches.
_QWEN_LANGUAGE_MARKER = re.compile(r"language [^\s<>]*<asr_text>")


def malformed_response(model_id: str) -> ProviderException:
    """Fixed-text error for an answer without a readable transcript."""
    return ProviderException(
        message=OPENAI_ASR_MALFORMED_MESSAGE.format(model_id=model_id),
        code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
    )


def _chat_content(payload: Mapping[str, Any]) -> object:
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        return None
    first = choices[0]
    message = first.get("message") if isinstance(first, Mapping) else None
    return message.get("content") if isinstance(message, Mapping) else None


def parse_transcription_text(payload: Mapping[str, Any], *, model_id: str) -> str:
    """Transcript of ``payload``, without Qwen3-ASR language markers.

    :raises ProviderException: ``PROVIDER_RESPONSE_INCOMPLETE`` when neither
        ``text`` nor ``choices[0].message.content`` is a string.
    """
    text = payload.get("text")
    if text is None:
        text = _chat_content(payload)
    if not isinstance(text, str):
        raise malformed_response(model_id)
    return _QWEN_LANGUAGE_MARKER.sub("", text)


def _seconds_to_ms(value: object) -> int | None:
    """``1.2345`` (seconds) -> ``1235``; ``None`` unless a finite non-negative number."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        millis = (Decimal(str(value)) * ASR_MS_PER_SECOND).quantize(
            Decimal(1), rounding=ROUND_HALF_UP
        )
    except InvalidOperation:
        return None
    return int(millis) if millis.is_finite() and millis >= 0 else None


def _optional_speaker(segment: Mapping[str, Any]) -> str | None:
    speaker = segment.get("speaker")
    return speaker if isinstance(speaker, str) else None


def parse_transcription_segments(
    payload: Mapping[str, Any], *, model_id: str
) -> tuple[AsrSentence, ...]:
    """Sentences of a ``verbose_json`` answer; empty when it has no ``segments``.

    ``start`` / ``end`` (display strings) stay ``None``: the upstream sends
    numbers only. An unreadable time becomes ``None``.

    :raises ProviderException: ``PROVIDER_RESPONSE_INCOMPLETE`` when
        ``segments`` is not a list of objects with a string ``text``.
    """
    segments = payload.get("segments")
    if segments is None:
        return ()
    if not isinstance(segments, list):
        raise malformed_response(model_id)
    sentences: list[AsrSentence] = []
    for index, segment in enumerate(segments):
        text = segment.get("text") if isinstance(segment, Mapping) else None
        if not isinstance(text, str):
            raise malformed_response(model_id)
        sentences.append(
            AsrSentence(
                index=index,
                speaker=_optional_speaker(segment),
                text=_QWEN_LANGUAGE_MARKER.sub("", text).strip(),
                start=None,
                end=None,
                start_ms=_seconds_to_ms(segment.get("start")),
                end_ms=_seconds_to_ms(segment.get("end")),
            )
        )
    return tuple(sentences)


__all__ = ["malformed_response", "parse_transcription_segments", "parse_transcription_text"]
