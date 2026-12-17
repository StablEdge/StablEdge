"""Repository protocol for video-domain usage records."""

from __future__ import annotations

from typing import Any, Mapping, Protocol, cast

from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.domain.models.video_generation_result import (
    VideoGenerationResult,
    VideoPricing,
)


def require_video_billing_identity_fields(
    *,
    user_uuid: str | None,
    company_uuid: str | None,
    caller_service: str | None,
) -> BillingIdentity:
    """Validate and canonicalise the caller identity at the repo boundary."""

    return BillingIdentity(
        user_uuid=cast(str, user_uuid),
        company_uuid=cast(str, company_uuid),
        caller_service=cast(str, caller_service),
    )


class VideoUsageBillingRepository(Protocol):
    """Repository protocol for video-domain ``multimedia_usage`` rows."""

    async def create_video_record(
        self,
        *,
        trace_id: str,
        request_id: str,
        provider: str,
        model_id: str,
        model_uuid: str | None,
        provider_model: str,
        result: VideoGenerationResult,
        request_snapshot: Mapping[str, Any],
        user_uuid: str | None = None,
        company_uuid: str | None = None,
        caller_service: str | None = None,
    ) -> VideoPricing | None:
        """Persist one successful video-domain usage row."""
        ...

    async def create_failure_record(
        self,
        *,
        trace_id: str,
        request_id: str,
        provider: str,
        model_id: str,
        provider_model: str | None,
        endpoint_kind: str,
        error_code: str,
        error_message: str,
        request_snapshot: Mapping[str, Any],
        user_uuid: str | None = None,
        company_uuid: str | None = None,
        caller_service: str | None = None,
        http_status_code: int | None = None,
        duration_ms: int | None = None,
        attempt_no: int = 1,
    ) -> None:
        """Persist one failed video-domain audit row."""
        ...


__all__ = [
    "VideoUsageBillingRepository",
    "require_video_billing_identity_fields",
]
