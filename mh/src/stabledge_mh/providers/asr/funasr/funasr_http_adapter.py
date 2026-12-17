"""HTTP adapter for the self-hosted synchronous FunASR service.

model-hub does not load FunASR models in-process; the gateway forwards the
locally saved audio to the upstream ``funasr_api.py`` (``/asr/text``,
``/asr/text-spk``, ``/asr/text-spk-time`` and ``/is_running``) and maps the
answer onto ASR domain results. Recognition runs inside the ASR worker
threads, so it uses a blocking ``httpx.Client``; the liveness probe runs on
the event loop and uses ``httpx.AsyncClient``.

Recognition failures carry a fixed Chinese message (it ends up in the
caller-visible task ``error``); the raw upstream detail stays in
``upstream_error`` for logs only.

The upstream address comes from the selected credential row (a
``multimedia_models`` row or the ``ASR_FUNASR_BASE_URL`` fallback) and the
read timeout from the model config (the row's own timeout). Failures are
classified by :mod:`app.providers.asr.asr_http_support`: connect failures and
HTTP 429 / 502 / 503 are retried on the same row first, HTTP 401 / 403 / 408 /
other 5xx and the other transport failures move on to another FunASR row;
codes and messages are
unchanged.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx

from stabledge_mh.config.asr_constants import (
    ASR_FUNASR_NOT_CONFIGURED_MESSAGE,
    FUNASR_CONNECT_TIMEOUT_SECONDS,
    FUNASR_PROVIDER_NAME,
    FUNASR_STATUS_TIMEOUT_SECONDS,
    FUNASR_UPSTREAM_AUDIO_CONTENT_TYPE,
    FUNASR_UPSTREAM_AUDIO_FIELD,
    FUNASR_UPSTREAM_IS_RUNNING_PATH,
    FUNASR_UPSTREAM_TEXT_PATH,
    FUNASR_UPSTREAM_TEXT_SPK_PATH,
    FUNASR_UPSTREAM_TEXT_SPK_TIME_PATH,
)
from stabledge_mh.domain.enums.asr_task_type_enum import AsrTaskTypeEnum
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.domain.models.asr_model import AsrModelConfig
from stabledge_mh.domain.models.asr_task import AsrRecognitionOptions, AsrServiceStatus, AsrTaskResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.providers.asr.asr_http_support import (
    endpoint_url,
    upstream_http_error,
    upstream_transport_error,
)
from stabledge_mh.providers.asr.funasr.funasr_response_parser import (
    parse_recognition_result,
    parse_service_status,
)
from stabledge_mh.providers.llm.transport_error_mapping import map_transport_error

_UPSTREAM_PATHS: dict[AsrTaskTypeEnum, str] = {
    AsrTaskTypeEnum.TEXT: FUNASR_UPSTREAM_TEXT_PATH,
    AsrTaskTypeEnum.TEXT_SPK: FUNASR_UPSTREAM_TEXT_SPK_PATH,
    AsrTaskTypeEnum.TEXT_SPK_TIME: FUNASR_UPSTREAM_TEXT_SPK_TIME_PATH,
}
_TRANSPORT_FAILURE_MESSAGES: dict[str, str] = {
    ErrorCodeEnum.PROVIDER_CONNECT_TIMEOUT.value: "FunASR 服务调用超时",
    ErrorCodeEnum.PROVIDER_READ_TIMEOUT.value: "FunASR 服务调用超时",
    ErrorCodeEnum.PROVIDER_CONNECTION_FAILED.value: "FunASR 服务连接失败",
    ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED.value: "FunASR 服务连接失败",
}
_TRANSPORT_FAILURE_DEFAULT_MESSAGE = "FunASR 服务调用失败"


def _form_fields(options: AsrRecognitionOptions) -> dict[str, str]:
    return {
        "language": options.language,
        "batch_size_s": str(options.batch_size_s),
        "merge_length_s": str(options.merge_length_s),
        "merge_vad": "true" if options.merge_vad else "false",
        "use_itn": "true" if options.use_itn else "false",
    }


def _decode_json(response: httpx.Response) -> dict[str, Any]:
    if not response.is_success:
        raise upstream_http_error(response, f"FunASR 服务返回 HTTP {response.status_code}")
    try:
        payload = response.json()
    except ValueError as exc:
        raise ProviderException(
            message="FunASR 服务返回的不是合法 JSON",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        ) from exc
    if not isinstance(payload, dict):
        raise ProviderException(
            message="FunASR 服务返回的 JSON 不是对象",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )
    return payload


def _recognition_transport_error(exc: httpx.HTTPError, url: str) -> RetryableProviderException:
    """Keep the error code / ``upstream_error``; swap the message for a fixed one."""
    mapped = map_transport_error(
        exc, operation="funasr recognition call", provider=FUNASR_PROVIDER_NAME, url=url
    )
    return upstream_transport_error(
        exc,
        mapped,
        _TRANSPORT_FAILURE_MESSAGES.get(mapped.code, _TRANSPORT_FAILURE_DEFAULT_MESSAGE),
    )


def _url(credential: ProviderCredential, path: str) -> str:
    if not (credential.base_url or "").strip():
        # The selector never yields such a row; kept as a guard.
        raise ConfigurationException(ASR_FUNASR_NOT_CONFIGURED_MESSAGE)
    return endpoint_url(credential.base_url, path)


class FunAsrHttpAdapter:
    """Call the upstream FunASR HTTP service."""

    def __init__(
        self,
        *,
        transport: httpx.BaseTransport | None = None,
        async_transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        """
        :param transport: test hook for recognition calls.
        :param async_transport: test hook for the liveness probe.
        """
        self._transport = transport
        self._async_transport = async_transport

    def recognize(
        self,
        *,
        task_type: AsrTaskTypeEnum,
        audio_path: str,
        options: AsrRecognitionOptions,
        model: AsrModelConfig,
        credential: ProviderCredential,
    ) -> AsrTaskResult:
        """Upload ``audio_path`` to the upstream route for ``task_type`` (blocking)."""
        url = _url(credential, _UPSTREAM_PATHS[task_type])
        timeout_seconds = model.timeout_seconds
        timeout = httpx.Timeout(
            timeout_seconds, connect=min(FUNASR_CONNECT_TIMEOUT_SECONDS, timeout_seconds)
        )
        try:
            with (
                open(audio_path, "rb") as audio,
                httpx.Client(timeout=timeout, transport=self._transport) as client,
            ):
                files = {
                    FUNASR_UPSTREAM_AUDIO_FIELD: (
                        Path(audio_path).name,
                        audio,
                        FUNASR_UPSTREAM_AUDIO_CONTENT_TYPE,
                    )
                }
                response = client.post(url, data=_form_fields(options), files=files)
        except httpx.HTTPError as exc:
            raise _recognition_transport_error(exc, url) from exc
        payload = _decode_json(response)
        return parse_recognition_result(task_type, payload, audio_path=audio_path)

    async def get_status(self, *, credential: ProviderCredential) -> AsrServiceStatus:
        """Forward the upstream ``/is_running`` liveness payload."""
        url = _url(credential, FUNASR_UPSTREAM_IS_RUNNING_PATH)
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(FUNASR_STATUS_TIMEOUT_SECONDS),
                transport=self._async_transport,
            ) as client:
                response = await client.get(url)
        except httpx.HTTPError as exc:
            raise map_transport_error(
                exc, operation="funasr is_running call", provider=FUNASR_PROVIDER_NAME, url=url
            ) from exc
        return parse_service_status(_decode_json(response))


__all__ = ["FunAsrHttpAdapter"]
