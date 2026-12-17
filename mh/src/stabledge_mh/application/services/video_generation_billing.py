"""Billing / failure-audit helpers for video task polling."""

from __future__ import annotations

from stabledge_mh.config.constants import VIDEO_GENERATION_LOGGER
from stabledge_mh.domain.models.video_generation_result import VideoGenerationResult
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask
from stabledge_mh.domain.models.video_model_config import VideoModelConfig
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.repo.video_usage_billing_repository import VideoUsageBillingRepository

logger = get_logger(VIDEO_GENERATION_LOGGER)


async def record_success(
    *,
    repository: VideoUsageBillingRepository | None,
    task: VideoGenerationTask,
    model: VideoModelConfig,
    result: VideoGenerationResult,
) -> VideoGenerationResult:
    """Persist one successful video usage row when a repository is wired."""

    if repository is None:
        return result
    result.pricing = await repository.create_video_record(
        trace_id=task.trace_id,
        request_id=task.request_id,
        provider=result.provider,
        model_id=task.model_id,
        model_uuid=model.uuid,
        provider_model=model.provider_model_name,
        result=result,
        request_snapshot=task.request_snapshot,
        user_uuid=task.user_uuid,
        company_uuid=task.company_uuid,
        caller_service=task.caller_service,
    )
    return result


async def record_failure(
    *,
    repository: VideoUsageBillingRepository | None,
    task: VideoGenerationTask,
    model: VideoModelConfig,
    error_code: str,
    error_message: str,
    http_status_code: int | None,
) -> None:
    """Best-effort failure record for terminal provider failures."""

    if repository is None:
        return
    try:
        await repository.create_failure_record(
            trace_id=task.trace_id,
            request_id=task.request_id,
            provider=task.provider,
            model_id=task.model_id,
            provider_model=model.provider_model_name,
            endpoint_kind="video_generation",
            error_code=error_code,
            error_message=error_message[:1000],
            request_snapshot=task.request_snapshot,
            user_uuid=task.user_uuid,
            company_uuid=task.company_uuid,
            caller_service=task.caller_service,
            http_status_code=http_status_code,
        )
    except Exception as exc:
        logger.warning(
            "video_usage failure-record persistence raised; ignoring "
            "to avoid masking provider terminal state "
            "provider=%s provider_model=%s error_code=%s "
            "trace_id=%s request_id=%s exception_type=%s",
            task.provider,
            model.provider_model_name,
            error_code,
            task.trace_id,
            task.request_id,
            type(exc).__name__,
            exc_info=True,
        )


def log_success_persistence_error(
    *,
    task: VideoGenerationTask,
    model: VideoModelConfig,
    exc: BaseException,
) -> None:
    """Structured log emitted when success usage persistence raises."""

    logger.error(
        "video_usage create_video_record persistence raised; "
        "task remains non-terminal so polling can retry billing "
        "provider=%s provider_model=%s provider_task_id=%s "
        "trace_id=%s request_id=%s exception_type=%s",
        task.provider,
        model.provider_model_name,
        task.provider_task_id,
        task.trace_id,
        task.request_id,
        type(exc).__name__,
        exc_info=True,
    )


__all__ = [
    "log_success_persistence_error",
    "record_failure",
    "record_success",
]
