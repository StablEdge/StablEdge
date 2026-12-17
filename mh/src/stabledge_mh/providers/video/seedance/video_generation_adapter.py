"""Seedance video generation adapter."""

from __future__ import annotations

import time
from typing import Any

import httpx

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.domain.models.video_generation_request import VideoGenerationRequest
from stabledge_mh.domain.models.video_generation_result import VideoGenerationResult
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask
from stabledge_mh.providers.video.seedance.client_factory import SeedanceVideoClientFactory
from stabledge_mh.providers.video.seedance.video_request_builder import build_create_task_body
from stabledge_mh.providers.video.seedance.video_retry import get_with_retries, post_with_retries
from stabledge_mh.providers.video.seedance.video_task_response_parser import (
    parse_create_task_id,
    parse_task_result,
)

_CREATE_TASK_PATH = "/contents/generations/tasks"
_QUERY_TASK_PATH_FORMAT = "/contents/generations/tasks/{provider_task_id}"


class SeedanceVideoGenerationAdapter:
    """Adapter for Seedance asynchronous content generation tasks."""

    def __init__(
        self,
        client_factory: SeedanceVideoClientFactory,
        *,
        max_retries: int = 1,
    ) -> None:
        self._client_factory = client_factory
        self._max_retries = max(0, max_retries)

    async def create_task(
        self,
        *,
        request: VideoGenerationRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> VideoGenerationTask:
        target_url = _join_url(credential.base_url, _CREATE_TASK_PATH)
        body = build_create_task_body(request=request, provider_model=relay_context.provider_model)
        headers = _headers(credential)
        async with self._client_factory.build(
            timeout_seconds=relay_context.timeout_seconds
        ) as client:
            response = await post_with_retries(
                client=client,
                url=target_url,
                headers=headers,
                json_body=body,
                max_retries=self._max_retries,
            )
        provider_task_id = parse_create_task_id(_safe_json(response))
        now_ms = _now_ms()
        return VideoGenerationTask(
            task_id=provider_task_id,
            trace_id=relay_context.trace_id,
            request_id=relay_context.request_id,
            status=VideoTaskStatusEnum.SUBMITTED,
            model_id=relay_context.model_id,
            provider=credential.provider.value,
            provider_model_name=relay_context.provider_model,
            request_snapshot=body,
            user_uuid="",
            company_uuid="",
            caller_service="",
            queued_at_ms=now_ms,
            gmt_create_ms=now_ms,
            gmt_modified_ms=now_ms,
            provider_task_id=provider_task_id,
            submitted_at_ms=now_ms,
        )

    async def get_task(
        self,
        *,
        provider_task_id: str,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> VideoGenerationResult:
        target_url = _join_url(
            credential.base_url,
            _QUERY_TASK_PATH_FORMAT.format(provider_task_id=provider_task_id),
        )
        headers = _headers(credential)
        async with self._client_factory.build(
            timeout_seconds=relay_context.timeout_seconds
        ) as client:
            response = await get_with_retries(
                client=client,
                url=target_url,
                headers=headers,
                max_retries=self._max_retries,
            )
        return parse_task_result(
            body=_safe_json(response),
            provider_model=relay_context.provider_model,
            provider_task_id=provider_task_id,
        )


def _headers(credential: ProviderCredential) -> dict[str, str]:
    if not credential.api_key:
        raise NonRetryableProviderException(
            message="Seedance credential is missing api_key",
            code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
        )
    return {
        "Authorization": f"Bearer {credential.api_key}",
        "Content-Type": "application/json",
    }


def _join_url(base_url: str, path: str) -> str:
    return f"{base_url.rstrip('/')}/{path.lstrip('/')}"


def _safe_json(response: httpx.Response) -> dict[str, Any]:
    try:
        raw = response.json()
    except Exception:  # noqa: BLE001
        return {}
    return raw if isinstance(raw, dict) else {}


def _now_ms() -> int:
    return int(time.time() * 1000)


__all__ = ["SeedanceVideoGenerationAdapter"]
