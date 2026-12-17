"""音视频转写工具 ``transcribe_media`` 的常量（单一来源）。

宿主侧对应 ``src-tauri/src/media_transcribe/{constants,codes}.rs`` 与网关路由
``security/server/routes/media_transcribe.rs``；改动需两边同步。
"""

from __future__ import annotations

from typing import Final, Literal

TRANSCRIBE_MEDIA_TOOL_NAME: Final = "transcribe_media"

#: 宿主 Security Gateway 路由（``routes::media_transcribe::ROUTE_MEDIA_TRANSCRIBE``）。
ROUTE_MEDIA_TRANSCRIBE: Final = "/secure/media/transcribe"

#: 宿主一次转写的总时限（``JOB_TOTAL_TIMEOUT``，3 小时）；sidecar 等待再多留余量，
#: 让宿主先报 ``MEDIA_TRANSCRIBE_TIMEOUT``，而不是这边先断开。
HOST_JOB_TIMEOUT_SECONDS: Final = 3 * 3_600
REQUEST_TIMEOUT_MARGIN_SECONDS: Final = 300
REQUEST_TIMEOUT_SECONDS: Final = HOST_JOB_TIMEOUT_SECONDS + REQUEST_TIMEOUT_MARGIN_SECONDS

#: 已过时的 ``output`` 参数（保留一个版本）的取值（宿主 ``OUTPUT_TEXT`` / ``OUTPUT_SPEAKERS`` /
#: ``OUTPUT_TIMESTAMPS``）：``speakers`` 等于 ``speakers=True``，``timestamps`` 等于 ``timestamps=True``。
OutputKind = Literal["text", "speakers", "timestamps"]
OUTPUT_TEXT: Final = "text"

#: 导出格式（宿主 ``FORMAT_*``）；srt / vtt / json 自带时间。
ExportFormat = Literal["txt", "md", "srt", "vtt", "json"]

#: 结果里的提醒（宿主 ``WARNING_*``）→ 给模型的说明。
WARNING_NOTES: Final[dict[str, str]] = {
    "speaker_missing": (
        "speakers were requested but the recognition result carried no speaker labels; the transcript is unlabelled"
    ),
    "speakers_per_segment": (
        "the media was split into segments; speaker labels are numbered per segment (P1-SPK0, P2-SPK0 …) "
        "and the same number in different segments may be different people"
    ),
    "speakers_dropped": (
        "the service recognises speakers together with timestamps; as requested, speaker labels are not output"
    ),
    "timestamps_missing": (
        "some sentences came back without times; they are shown without a time range and left out of srt / vtt"
    ),
    "trim_clamped": "end was past the end of the media and was clamped to the media length",
}

#: 网关错误体：``{"success": false, "error": {"code", "message", "asr_code"?, "retryable"}}``；
#: 越界等安全裁决沿用网关统一错误体（``error.type``，没有 ``code``）。
GATEWAY_ERROR_FIELD: Final = "error"
GATEWAY_ERROR_CODE_FIELD: Final = "code"
GATEWAY_ERROR_TYPE_FIELD: Final = "type"
GATEWAY_ERROR_MESSAGE_FIELD: Final = "message"
GATEWAY_ERROR_ASR_CODE_FIELD: Final = "asr_code"
GATEWAY_ERROR_RETRYABLE_FIELD: Final = "retryable"

#: 网关不可达等没有结构化错误体时用的码。
ERROR_GATEWAY_UNAVAILABLE: Final = "MEDIA_TRANSCRIBE_GATEWAY_UNAVAILABLE"
#: 工具返回文本的错误前缀，与其它工具一致。
ERROR_PREFIX: Final = "[error]"
#: 可重试错误附在说明后的提示。
RETRY_HINT: Final = "（可稍后重试）"
