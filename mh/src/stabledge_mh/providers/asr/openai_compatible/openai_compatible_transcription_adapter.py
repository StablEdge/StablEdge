"""Adapter for OpenAI-compatible ``POST {base_url}/audio/transcriptions``.

Serves the self-hosted vLLM Qwen3-ASR / Whisper deployments and 智谱云
``glm-asr-2512``. The form is the
saved audio, ``model = provider_model`` and the YAML ``default_params``; the
FunASR form options of the request are not used. ``Authorization: Bearer`` is
only sent when the row has a key.

Failures carry fixed Chinese messages naming the model (they reach the
caller-visible task ``error``); the upstream body excerpt stays in
``upstream_error`` for logs only and the key never appears anywhere. The
retry class of each failure (same row / next row / none) comes from
:mod:`app.providers.asr.asr_http_support`; the one exception is
智谱's "balance exhausted" answer, which fails the task at once with its own
message.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx

from stabledge_mh.config.asr_constants import (
    ASR_CONTENT_TYPE_SUFFIXES,
    ASR_MODEL_TASK_TYPE_UNSUPPORTED_MESSAGE,
    ASR_UPSTREAM_CONNECT_TIMEOUT_SECONDS,
    OPENAI_ASR_BALANCE_EXHAUSTED_MESSAGE,
    OPENAI_ASR_CALL_FAILED_MESSAGE,
    OPENAI_ASR_CONNECTION_MESSAGE,
    OPENAI_ASR_DEFAULT_CONTENT_TYPE,
    OPENAI_ASR_FILE_FIELD,
    OPENAI_ASR_HTTP_ERROR_MESSAGE,
    OPENAI_ASR_MODEL_FIELD,
    OPENAI_ASR_TIMEOUT_MESSAGE,
    OPENAI_ASR_TRANSCRIPTIONS_PATH,
    ZAI_ASR_BALANCE_EXHAUSTED_CODES,
)
from stabledge_mh.domain.enums.asr_task_type_enum import AsrTaskTypeEnum
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.domain.models.asr_model import AsrModelConfig, AsrParamValue
from stabledge_mh.domain.models.asr_task import AsrRecognitionOptions, AsrTaskResult, AsrTextResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.providers.asr.asr_http_support import (
    endpoint_url,
    response_detail,
    upstream_http_error,
    upstream_transport_error,
)
from stabledge_mh.providers.asr.openai_compatible.openai_compatible_transcription_parser import (
    malformed_response,
    parse_transcription_text,
)
from stabledge_mh.providers.llm.transport_error_mapping import map_transport_error

_TIMEOUT_CODES = frozenset(
    {ErrorCodeEnum.PROVIDER_CONNECT_TIMEOUT.value, ErrorCodeEnum.PROVIDER_READ_TIMEOUT.value}
)
_CONNECTION_CODES = frozenset(
    {
        ErrorCodeEnum.PROVIDER_CONNECTION_FAILED.value,
        ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED.value,
    }
)
# ``.wav`` -> ``audio/wav``: the first media type listed for each suffix.
_SUFFIX_CONTENT_TYPES: dict[str, str] = {}
for _media_type, _suffix in ASR_CONTENT_TYPE_SUFFIXES.items():
    _SUFFIX_CONTENT_TYPES.setdefault(_suffix, _media_type)


def _form_value(value: AsrParamValue) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _form_fields(model: AsrModelConfig) -> dict[str, str]:
    fields = {key: _form_value(value) for key, value in model.default_params.items()}
    fields[OPENAI_ASR_MODEL_FIELD] = model.provider_model
    return fields


def _content_type(audio_path: str) -> str:
    suffix = Path(audio_path).suffix.lower()
    return _SUFFIX_CONTENT_TYPES.get(suffix, OPENAI_ASR_DEFAULT_CONTENT_TYPE)


def _headers(credential: ProviderCredential) -> dict[str, str]:
    api_key = (credential.api_key or "").strip()
    return {"Authorization": f"Bearer {api_key}"} if api_key else {}


def _transport_error(
    exc: httpx.HTTPError, *, url: str, model: AsrModelConfig
) -> RetryableProviderException:
    """Keep the precise code / ``upstream_error``; use a fixed message."""
    mapped = map_transport_error(
        exc, operation="asr transcription call", provider=model.provider.value, url=url
    )
    if mapped.code in _TIMEOUT_CODES:
        template = OPENAI_ASR_TIMEOUT_MESSAGE
    elif mapped.code in _CONNECTION_CODES:
        template = OPENAI_ASR_CONNECTION_MESSAGE
    else:
        template = OPENAI_ASR_CALL_FAILED_MESSAGE
    return upstream_transport_error(exc, mapped, template.format(model_id=model.model_id))


def _balance_exhausted(response: httpx.Response, model: AsrModelConfig) -> bool:
    """智谱 error body ``{"error": {"code": "1113", ...}}`` (account without balance)."""
    if model.provider is not ProviderEnum.ZAI:
        return False
    try:
        body = response.json()
    except ValueError:
        return False
    error = body.get("error") if isinstance(body, dict) else None
    code = error.get("code") if isinstance(error, dict) else None
    return code is not None and str(code).strip() in ZAI_ASR_BALANCE_EXHAUSTED_CODES


def _balance_exhausted_error(response: httpx.Response, model: AsrModelConfig) -> ProviderException:
    """Not retryable: neither this row nor another one is tried again."""
    return ProviderException(
        message=OPENAI_ASR_BALANCE_EXHAUSTED_MESSAGE.format(model_id=model.model_id),
        code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
        upstream_error={"status_code": response.status_code, "detail": response_detail(response)},
    )


def _decode(response: httpx.Response, model: AsrModelConfig) -> dict[str, Any]:
    if not response.is_success:
        if _balance_exhausted(response, model):
            raise _balance_exhausted_error(response, model)
        raise upstream_http_error(
            response,
            OPENAI_ASR_HTTP_ERROR_MESSAGE.format(
                model_id=model.model_id, status_code=response.status_code
            ),
        )
    try:
        payload = response.json()
    except ValueError as exc:
        raise malformed_response(model.model_id) from exc
    if not isinstance(payload, dict):
        raise malformed_response(model.model_id)
    return payload


class OpenAiCompatibleTranscriptionAdapter:
    """Blocking client of one OpenAI-compatible transcription endpoint row."""

    def __init__(self, *, transport: httpx.BaseTransport | None = None) -> None:
        """
        :param transport: test hook (``httpx.MockTransport``); real network otherwise.
        """
        self._transport = transport

    def recognize(
        self,
        *,
        task_type: AsrTaskTypeEnum,
        audio_path: str,
        options: AsrRecognitionOptions,
        model: AsrModelConfig,
        credential: ProviderCredential,
    ) -> AsrTaskResult:
        """Upload ``audio_path`` and return its transcript (``text`` tasks only)."""
        if task_type is not AsrTaskTypeEnum.TEXT:
            # Submit already rejects this (capabilities); never call upstream for it.
            raise ConfigurationException(
                ASR_MODEL_TASK_TYPE_UNSUPPORTED_MESSAGE.format(
                    model_id=model.model_id, task_type=task_type.value
                )
            )
        url = endpoint_url(credential.base_url, OPENAI_ASR_TRANSCRIPTIONS_PATH)
        timeout = httpx.Timeout(
            model.timeout_seconds,
            connect=min(ASR_UPSTREAM_CONNECT_TIMEOUT_SECONDS, model.timeout_seconds),
        )
        try:
            with (
                open(audio_path, "rb") as audio,
                httpx.Client(timeout=timeout, transport=self._transport) as client,
            ):
                files = {
                    OPENAI_ASR_FILE_FIELD: (Path(audio_path).name, audio, _content_type(audio_path))
                }
                response = client.post(
                    url, data=_form_fields(model), files=files, headers=_headers(credential)
                )
        except httpx.HTTPError as exc:
            raise _transport_error(exc, url=url, model=model) from exc
        payload = _decode(response, model)
        text = parse_transcription_text(payload, model_id=model.model_id)
        return AsrTextResult(text=text, audio_path=audio_path)


__all__ = ["OpenAiCompatibleTranscriptionAdapter"]
