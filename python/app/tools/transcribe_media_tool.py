"""音视频转写工具 ``transcribe_media``：把工作区里的录音、视频转成文字。

全部经宿主 ``/secure/media/transcribe`` 执行：宿主按对话工作区校验文件，用随包 ffmpeg 转码、切段（可只转
一段），调已开通的语音识别服务逐段识别，按需渲染 txt / md / srt / vtt / json 写进 ``transcripts/``，只把文本
和文件路径回来；音频字节与凭据不经 sidecar。日志不记路径和文字。
"""

from __future__ import annotations

import logging
from typing import Any

import httpx

from app.config import config as app_config
from app.primitives.tools import tool
from app.runtime.context import current_thread_id, fs_scope_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools.media_transcribe_constants import (
    ERROR_GATEWAY_UNAVAILABLE,
    ERROR_PREFIX,
    GATEWAY_ERROR_ASR_CODE_FIELD,
    GATEWAY_ERROR_CODE_FIELD,
    GATEWAY_ERROR_FIELD,
    GATEWAY_ERROR_MESSAGE_FIELD,
    GATEWAY_ERROR_RETRYABLE_FIELD,
    GATEWAY_ERROR_TYPE_FIELD,
    RETRY_HINT,
    TRANSCRIBE_MEDIA_TOOL_NAME,
    WARNING_NOTES,
    ExportFormat,
    OutputKind,
)

logger = logging.getLogger(__name__)

_SEPARATOR = "---"


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(app_config.rust_security_url)


def _error_detail(response: httpx.Response) -> dict[str, Any]:
    try:
        body = response.json()
    except ValueError:
        return {}
    detail = body.get(GATEWAY_ERROR_FIELD) if isinstance(body, dict) else None
    return detail if isinstance(detail, dict) else {}


def format_gateway_error(error: httpx.HTTPStatusError) -> str:
    """网关错误 → ``[error] CODE (asr_code): message``；越界等安全裁决没有 code 时用 ``type``。"""
    detail = _error_detail(error.response)
    code = detail.get(GATEWAY_ERROR_CODE_FIELD) or detail.get(GATEWAY_ERROR_TYPE_FIELD)
    code = str(code) if code else f"HTTP {error.response.status_code}"
    asr_code = detail.get(GATEWAY_ERROR_ASR_CODE_FIELD)
    label = f"{code} ({asr_code})" if asr_code else code
    message = str(detail.get(GATEWAY_ERROR_MESSAGE_FIELD) or "").strip()
    if detail.get(GATEWAY_ERROR_RETRYABLE_FIELD) is True:
        message += RETRY_HINT
    return f"{ERROR_PREFIX} {label}: {message}" if message else f"{ERROR_PREFIX} {label}"


def _summary(result: dict[str, Any]) -> str:
    summary = (
        f"transcribed: {result.get('duration_seconds', 0):.1f} s of media, "
        f"{result.get('segments', 0)} segment(s), {result.get('chars', 0)} chars, "
        f"speakers={result.get('diarization', 'off')}, "
        f"timestamps={'on' if result.get('timestamps') else 'off'}"
    )
    trimmed = result.get("trimmed")
    if isinstance(trimmed, dict):
        summary += f", trimmed {trimmed.get('start', 0):.1f}-{trimmed.get('end', 0):.1f} s"
    return summary


def _warning_lines(result: dict[str, Any]) -> list[str]:
    warnings = result.get("warnings")
    if not isinstance(warnings, list):
        return []
    return [f"note: {WARNING_NOTES.get(str(code), str(code))}" for code in warnings]


def _export_lines(result: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    exports = [item for item in result.get("exports") or [] if isinstance(item, dict)]
    if exports:
        lines.append("files:")
        lines.extend(f"- {item.get('format')}: {item.get('path')}" for item in exports)
    for item in result.get("export_errors") or []:
        if isinstance(item, dict):
            lines.append(
                f"export_error: {item.get('format')}: {item.get(GATEWAY_ERROR_CODE_FIELD)}: "
                f"{item.get(GATEWAY_ERROR_MESSAGE_FIELD)}"
            )
    return lines


def format_result(result: dict[str, Any]) -> str:
    """宿主成功结果 → 给模型的文本：摘要、提醒、导出文件，分隔线，再是全文或预览。"""
    lines = [_summary(result), *_warning_lines(result), *_export_lines(result)]
    saved_to = result.get("saved_to")
    if saved_to:
        lines.append(f"saved_to: {saved_to} (full transcript; read it with text_file)")
    save_error = result.get("save_error")
    if isinstance(save_error, dict):
        lines.append(
            f"save_error: {save_error.get(GATEWAY_ERROR_CODE_FIELD)}: {save_error.get(GATEWAY_ERROR_MESSAGE_FIELD)}"
        )
    lines.append(_SEPARATOR)
    text = result.get("text")
    if isinstance(text, str):
        lines.append(text)
    else:
        lines.append(str(result.get("preview") or ""))
        lines.append(f"{_SEPARATOR}\n(preview only; the full transcript is in saved_to)")
    return "\n".join(lines)


@tool(TRANSCRIBE_MEDIA_TOOL_NAME)
async def transcribe_media(
    path: str,
    speakers: bool = False,
    timestamps: bool = False,
    formats: list[ExportFormat] | None = None,
    start: str = "",
    end: str = "",
    language: str = "",
    save_to: str = "",
    output: OutputKind | None = None,
) -> str:
    """Transcribe speech in a workspace audio or video file to text (meetings, interviews, memos, lectures).

    The host converts and splits the media with its bundled ffmpeg and sends it to the speech recognition service
    enabled for this account; only text and file paths come back. Long media can take several minutes. Videos use
    their first audio track. Up to 4 hours per file.

    Args:
        path: audio or video file, relative to the workspace or absolute (e.g. mp3, wav, m4a, aac, flac, ogg,
            opus, mp4, mov, mkv, webm).
        speakers: label lines by speaker (``SPK0：...``). Off by default; only turn it on when the user needs to
            know who said what. Fails with ``MEDIA_TRANSCRIBE_DIARIZATION_UNSUPPORTED`` if the service can't.
        timestamps: prefix each sentence with ``[MMM:SS.ss - MMM:SS.ss]``. Off by default. Fails with
            ``MEDIA_TRANSCRIBE_TIMESTAMPS_UNSUPPORTED`` if the service can't give times.
        formats: files to export, any of ``txt``, ``md``, ``srt``, ``vtt``, ``json`` (srt / vtt / json carry
            sentence times, so they need a service with timestamps). Files go to ``transcripts/`` in the
            conversation's working folder (or the conversation's own output folder when that is unavailable),
            named after the source and never overwriting (``meeting.srt``, ``meeting-2.srt`` ...).
        start: optional start of the part to transcribe: seconds (``90``) or ``mm:ss`` / ``hh:mm:ss(.ms)``.
        end: optional end of the part to transcribe, same format; times in the result stay relative to the
            whole file.
        language: optional language hint such as ``zh``, ``en`` or ``en-US``; leave empty to auto-detect.
        save_to: optional file path to write the full transcript to (overwrites it); cannot be combined with
            ``formats``. Without both, transcripts longer than 20000 characters are saved to ``transcripts/``
            and only a preview is returned.
        output: deprecated, use ``speakers`` / ``timestamps``. ``speakers`` means speakers=True,
            ``timestamps`` means timestamps=True (no longer implies speakers).

    Returns:
        A short summary, ``note:`` lines, the exported ``files:``, then ``---`` and the transcript (or a preview
        plus ``saved_to``). On failure ``[error] <code>: <message>``, e.g. ``MEDIA_TRANSCRIBE_DISABLED`` (speech
        recognition not enabled for this account; tell the user), ``MEDIA_TRANSCRIBE_NO_AUDIO``,
        ``MEDIA_TRANSCRIBE_NO_SPEECH``, ``MEDIA_TRANSCRIBE_TRIM_OUT_OF_RANGE``.
    """
    thread = fs_scope_thread_id() or current_thread_id.get() or ""
    try:
        result = await _proxy().media_transcribe(
            thread_id=thread,
            path=path,
            speakers=bool(speakers),
            timestamps=bool(timestamps),
            formats=list(formats or []),
            start=start.strip() or None,
            end=end.strip() or None,
            output=output or None,
            language=language.strip() or None,
            save_to=save_to.strip() or None,
        )
    except httpx.HTTPStatusError as error:
        formatted = format_gateway_error(error)
        logger.warning("transcribe_media failed: status=%s", error.response.status_code)
        return formatted
    except httpx.HTTPError as error:
        logger.warning("transcribe_media gateway unreachable: %s", type(error).__name__)
        return f"{ERROR_PREFIX} {ERROR_GATEWAY_UNAVAILABLE}: 无法连接宿主，请稍后重试"
    return format_result(result)


ALL_TRANSCRIBE_MEDIA_TOOLS = [transcribe_media]
