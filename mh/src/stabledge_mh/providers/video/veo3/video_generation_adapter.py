"""Veo 3 (Vertex AI) video generation adapter.

Implements ``create_task`` / ``get_task`` for Vertex AI Veo 3 LRO API.

核心差异 vs Seedance：
  - 认证：OAuth2 (google.auth.default()) 而非 API Key
  - create_task：POST :predictLongRunning（非 /contents/generations/tasks）
  - get_task：POST :fetchPredictOperation（非 GET /tasks/{id}）
  - 图片：base64 或 GCS 路径（非直传 URL）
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
from stabledge_mh.providers.video.veo3.auth import GoogleAdcAuth
from stabledge_mh.providers.video.veo3.client_factory import Veo3VideoClientFactory
from stabledge_mh.providers.video.veo3.gcs_media_manager import Veo3GcsMediaManager
from stabledge_mh.providers.video.veo3.video_request_builder import (
    build_create_task_body,
    resolve_media,
)
from stabledge_mh.providers.video.veo3.video_retry import post_with_retries
from stabledge_mh.providers.video.veo3.video_task_response_parser import (
    parse_create_task_id,
    parse_operation_error,
    parse_operation_result,
)


class Veo3VideoGenerationAdapter:
    """Adapter for Vertex AI Veo 3 Long Running Operations.

    全 Veo 3.x 系列共用这一个 adapter。仅 model_id 不同。
    """

    def __init__(
        self,
        client_factory: Veo3VideoClientFactory,
        auth: GoogleAdcAuth | None = None,
        *,
        project_id: str,
        location: str = "us-central1",
        api_key: str | None = None,
        gcs_manager: Veo3GcsMediaManager | None = None,
        max_retries: int = 1,
    ) -> None:
        self._client_factory = client_factory
        self._auth = auth
        self._project_id = project_id
        self._location = location
        self._api_key = api_key
        self._gcs_manager = gcs_manager
        self._max_retries = max(0, max_retries)

    async def create_task(
        self,
        *,
        request: VideoGenerationRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> VideoGenerationTask:
        """Submit a video generation request via predictLongRunning."""
        # 1. 构建 body
        body = build_create_task_body(
            request=request,
            provider_model=relay_context.provider_model,
        )

        url = self._build_create_url(model_id=relay_context.provider_model)
        if self._api_key:
            headers = self._headers()
        else:
            token = await self._auth.get_token()
            headers = self._headers(token)

        async with self._client_factory.build(
            timeout_seconds=relay_context.timeout_seconds,
        ) as client:
            # 2. 解析媒体占位（OSS download → base64 或 upload GCS）
            body = await resolve_media(
                body=body,
                client=client,
                gcs_manager=self._gcs_manager,
            )

            # 3. POST :predictLongRunning
            response = await post_with_retries(
                client=client,
                url=url,
                headers=headers,
                json_body=body,
                max_retries=self._max_retries,
                auth=self._auth if not self._api_key else None,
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
        """Check Veo 3 LRO status via POST :fetchPredictOperation.

        ⚠️ 和 Seedance 最关键的差异：
          Seedance: GET  /contents/generations/tasks/{id}
          Veo 3:    POST /models/{model}:fetchPredictOperation
                      Body: {"operationName": "projects/.../operations/xxx"}

        LRO 响应：
          done=false                              → RUNNING
          done=true + response.videos[].gcsUri    → SUCCEEDED
          done=true + error                       → FAILED
        """
        url = self._build_fetch_url(model_id=relay_context.provider_model)
        if self._api_key:
            headers = self._headers()
        else:
            token = await self._auth.get_token()
            headers = self._headers(token)

        body = {"operationName": provider_task_id}

        async with self._client_factory.build(
            timeout_seconds=relay_context.timeout_seconds,
        ) as client:
            response = await post_with_retries(
                client=client,
                url=url,
                headers=headers,
                json_body=body,
                max_retries=self._max_retries,
                auth=self._auth if not self._api_key else None,
            )

        resp_body = _safe_json(response)

        # --- LRO done 检查 ---
        if not resp_body.get("done"):
            return VideoGenerationResult(
                provider=credential.provider.value,
                model=relay_context.provider_model,
                provider_task_id=provider_task_id,
                status=VideoTaskStatusEnum.RUNNING,
                raw_response=dict(resp_body),
            )

        if "response" in resp_body:
            result = parse_operation_result(
                body=resp_body,
                provider_model=relay_context.provider_model,
                provider_task_id=provider_task_id,
            )
            # GCS 视频转存
            if result.video is not None and self._gcs_manager is not None:
                persisted = await self._gcs_manager.persist_video(
                    video=result.video,
                    task_id=provider_task_id,
                )
                if persisted is not None:
                    result.video.url = persisted.url
            return result

        if "error" in resp_body:
            return parse_operation_error(
                body=resp_body,
                provider_model=relay_context.provider_model,
                provider_task_id=provider_task_id,
            )

        return VideoGenerationResult(
            provider=credential.provider.value,
            model=relay_context.provider_model,
            provider_task_id=provider_task_id,
            status=VideoTaskStatusEnum.FAILED,
            raw_response=dict(resp_body),
            error_code="UNKNOWN",
            error_message="LRO done=true but missing both response and error",
        )

    def _build_create_url(self, *, model_id: str) -> str:
        return (
            f"https://{self._location}-aiplatform.googleapis.com/v1/"
            f"projects/{self._project_id}/locations/{self._location}/"
            f"publishers/google/models/{model_id}:predictLongRunning"
        )

    def _build_fetch_url(self, *, model_id: str) -> str:
        return (
            f"https://{self._location}-aiplatform.googleapis.com/v1/"
            f"projects/{self._project_id}/locations/{self._location}/"
            f"publishers/google/models/{model_id}:fetchPredictOperation"
        )

    def _headers(self, token: str | None = None) -> dict[str, str]:
        if self._api_key:
            return {
                "X-Goog-Api-Key": self._api_key,
                "Content-Type": "application/json",
            }
        return {
            "Authorization": f"Bearer {token}" if token else "",
            "Content-Type": "application/json",
        }


def _safe_json(response: httpx.Response) -> dict[str, Any]:
    try:
        raw = response.json()
    except Exception:  # noqa: BLE001
        return {}
    return raw if isinstance(raw, dict) else {}


def _now_ms() -> int:
    return int(time.time() * 1000)


__all__ = ["Veo3VideoGenerationAdapter"]
