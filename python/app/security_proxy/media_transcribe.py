from __future__ import annotations

from typing import Any

from app.tools.media_transcribe_constants import REQUEST_TIMEOUT_SECONDS, ROUTE_MEDIA_TRANSCRIBE


class MediaTranscribeMixin:
    async def media_transcribe(
        self,
        *,
        thread_id: str,
        path: str,
        speakers: bool = False,
        timestamps: bool = False,
        formats: list[str] | None = None,
        start: str | None = None,
        end: str | None = None,
        output: str | None = None,
        language: str | None = None,
        save_to: str | None = None,
    ) -> dict[str, Any]:
        """音视频转写：宿主按对话工作区校验 ``path``，自己转码、提交识别，只把文本和导出文件路径回来。

        音频字节与凭据都不经 sidecar。没给的可选项不放进请求体；``output`` 已过时，只在调用方给了时
        才带上。网关错误按 ``httpx.HTTPStatusError`` 抛出（保留错误体），由调用方按 ``error.code`` 映射。
        """
        body: dict[str, Any] = {
            "thread_id": thread_id,
            "path": path,
            "speakers": speakers,
            "timestamps": timestamps,
        }
        optional: dict[str, Any] = {
            "formats": list(formats) if formats else None,
            "start": start,
            "end": end,
            "output": output,
            "language": language,
            "save_to": save_to,
        }
        body.update({key: value for key, value in optional.items() if value})
        post = self._post_json  # type: ignore[attr-defined]
        data = await post(ROUTE_MEDIA_TRANSCRIBE, body, REQUEST_TIMEOUT_SECONDS)
        return dict(data) if isinstance(data, dict) else {}
