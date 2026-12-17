"""Kling (可灵) video generation adapter.

Implements ``create_task`` / ``get_task`` for Kling Omni API.

Kling 与 Seedance 高度一致：
  - 认证：Bearer token（API Key 直用，静态）
  - create_task：POST /v1/videos/omni-video
  - get_task：GET /v1/videos/omni-video/{task_id}
  - 媒体：URL 直传（无需 base64 / GCS 下载）
"""

from __future__ import annotations

import time
from typing import Any

import httpx

from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.domain.models.video_generation_request import VideoGenerationRequest
from stabledge_mh.domain.models.video_generation_result import VideoGenerationResult
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask
from stabledge_mh.providers.video.kling.auth import build_headers
from stabledge_mh.providers.video.kling.client_factory import KlingVideoClientFactory
from stabledge_mh.providers.video.kling.video_request_builder import (
    build_create_task_body,
)
from stabledge_mh.providers.video.kling.video_retry import get_with_retries, post_with_retries
from stabledge_mh.providers.video.kling.video_task_response_parser import (
    parse_create_task_id,
    parse_task_result,
)

_CREATE_PATH = "/v1/videos/omni-video"
_QUERY_PATH_FORMAT = "/v1/videos/omni-video/{provider_task_id}"


class KlingVideoGenerationAdapter:
    """Adapter for Kling (可灵) Omni API.

    全 kling-video-o1 / kling-v3-omni 共用这一个 adapter。
    """

    def __init__(
        self,
        client_factory: KlingVideoClientFactory,
        *,
        base_url: str,
        max_retries: int = 1,
    ) -> None:
        self._client_factory = client_factory
        self._base_url = base_url.rstrip("/")
        self._max_retries = max(0, max_retries)

    async def create_task(
        self,
        *,
        request: VideoGenerationRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> VideoGenerationTask:
        """Submit a video generation request via Kling Omni API.

        步骤：
          1. 构建 body（build_create_task_body）
          2. 构建 auth headers（credential.api_key → Bearer token）
          3. POST /v1/videos/omni-video
          4. 提取 data.task_id
        """
        body = build_create_task_body(
            request=request,
            provider_model=relay_context.provider_model,
        )

        url = _join_url(self._base_url, _CREATE_PATH)
        headers = build_headers(credential=credential)

        async with self._client_factory.build(
            timeout_seconds=relay_context.timeout_seconds,
        ) as client:
            response = await post_with_retries(
                client=client,
                url=url,
                headers=headers,
                json_body=body,
                max_retries=self._max_retries,
            )

        resp_body = _safe_json(response)
        provider_task_id = parse_create_task_id(resp_body)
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
        """Check Kling task status via GET /v1/videos/omni-video/{task_id}.

        状态映射：
          submitted / processing  -> RUNNING
          succeed                 -> SUCCEEDED（解析 videos）
          failed                  -> FAILED（解析 error）
        """
        url = _join_url(
            self._base_url,
            _QUERY_PATH_FORMAT.format(provider_task_id=provider_task_id),
        )
        headers = build_headers(credential=credential)

        async with self._client_factory.build(
            timeout_seconds=relay_context.timeout_seconds,
        ) as client:
            response = await get_with_retries(
                client=client,
                url=url,
                headers=headers,
                max_retries=self._max_retries,
            )

        return parse_task_result(
            body=_safe_json(response),
            provider_model=relay_context.provider_model,
            provider_task_id=provider_task_id,
        )


def _join_url(base_url: str, path: str) -> str:
    return f"{base_url}/{path.lstrip('/')}"


def _safe_json(response: httpx.Response) -> dict[str, Any]:
    try:
        raw = response.json()
    except Exception:  # noqa: BLE001
        return {}
    return raw if isinstance(raw, dict) else {}


def _now_ms() -> int:
    return int(time.time() * 1000)


__all__ = ["KlingVideoGenerationAdapter"]
