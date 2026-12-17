"""Shared helpers for async image worker runtime."""

from __future__ import annotations

import os
import socket
import time
import uuid
from dataclasses import dataclass
from typing import Any

from stabledge_mh.api.v1._image_response_projection import response_from_result
from stabledge_mh.application.commands.image_generation_create_command import (
    ImageGenerationCreateCommand,
)
from stabledge_mh.config.constants import (
    DEFAULT_IMAGE_ASPECT_RATIO,
    DEFAULT_IMAGE_MODE,
    DEFAULT_IMAGE_N,
    DEFAULT_IMAGE_NORMALIZE_TO_OSS,
    DEFAULT_IMAGE_QUALITY,
    DEFAULT_IMAGE_RESPONSE_FORMAT,
    DEFAULT_IMAGE_SIZE,
)
from stabledge_mh.domain.enums.image_job_kind_enum import kind_to_route_capability
from stabledge_mh.domain.enums.image_job_status_enum import ImageJobStatusEnum
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.domain.models.image_generation_job import ImageGenerationJob
from stabledge_mh.services.image_pricing_lock_resolver import lock_from_job_columns


def now_ms() -> int:
    return int(time.time() * 1000)


def default_consumer_name() -> str:
    host = socket.gethostname() or "host"
    pid = os.getpid()
    suffix = uuid.uuid4().hex[:8]
    return f"{host}.{pid}.{suffix}"


@dataclass(slots=True)
class WorkerOutcome:
    handled: bool
    status: ImageJobStatusEnum | None
    error_code: str | None
    duration_ms: int


def command_from_job(*, job: ImageGenerationJob) -> ImageGenerationCreateCommand:
    """Reconstruct sync command from persisted async job."""
    request_snapshot = job.request_snapshot or {}
    billing_identity = BillingIdentity(
        user_uuid=job.user_uuid,
        company_uuid=job.company_uuid,
        caller_service=job.caller_service,
    )
    return ImageGenerationCreateCommand(
        trace_id=job.trace_id,
        request_id=job.request_id,
        model_id=job.model_id,
        prompt=str(request_snapshot.get("prompt") or ""),
        billing_identity=billing_identity,
        image_urls=list(request_snapshot.get("image_urls") or []),
        aspect_ratio=str(request_snapshot.get("aspect_ratio") or DEFAULT_IMAGE_ASPECT_RATIO),
        size=str(request_snapshot.get("size") or DEFAULT_IMAGE_SIZE),
        quality=str(request_snapshot.get("quality") or DEFAULT_IMAGE_QUALITY),
        mode=str(request_snapshot.get("mode") or DEFAULT_IMAGE_MODE),
        n=int(request_snapshot.get("n") or DEFAULT_IMAGE_N),
        background=str(request_snapshot.get("background") or "auto"),
        output_format=str(request_snapshot.get("output_format") or "auto"),
        response_format=str(
            request_snapshot.get("response_format") or DEFAULT_IMAGE_RESPONSE_FORMAT
        ),
        normalize_to_oss=bool(
            request_snapshot.get("normalize_to_oss")
            if "normalize_to_oss" in request_snapshot
            else DEFAULT_IMAGE_NORMALIZE_TO_OSS
        ),
        extra=dict(request_snapshot.get("extra") or {}),
        user=request_snapshot.get("user"),
        capability=kind_to_route_capability(job.kind),
        task_id=job.job_id,
        pricing_lock=lock_from_job_columns(
            locked_pricing_id=job.locked_pricing_id,
            pricing_locked_at_ms=job.pricing_locked_at_ms,
        ),
    )


def result_to_snapshot(
    *,
    result: Any,
    request_snapshot: dict[str, Any],
    request_model_id: str,
    trace_id: str,
    request_id: str,
) -> dict[str, Any]:
    """Project ImageGenerationResult into a JSON-safe response snapshot."""
    from stabledge_mh.api.schemas.request import ImageGenerationRequest as ApiRequest

    snapshot = dict(request_snapshot)
    snapshot.setdefault("model", request_model_id)
    try:
        api_request = ApiRequest.model_validate(snapshot)
    except Exception:  # noqa: BLE001
        api_request = ApiRequest(
            model=request_model_id,
            prompt=str(snapshot.get("prompt") or "image"),
            aspect_ratio=str(snapshot.get("aspect_ratio") or DEFAULT_IMAGE_ASPECT_RATIO),
            size=str(snapshot.get("size") or DEFAULT_IMAGE_SIZE),
            quality=str(snapshot.get("quality") or DEFAULT_IMAGE_QUALITY),
        )
    response = response_from_result(
        result=result,
        request=api_request,
        trace_id=trace_id,
        request_id=request_id,
    )
    return response.model_dump(mode="json")


__all__ = [
    "WorkerOutcome",
    "command_from_job",
    "default_consumer_name",
    "now_ms",
    "result_to_snapshot",
]
