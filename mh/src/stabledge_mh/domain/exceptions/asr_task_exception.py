"""Domain exceptions for the asynchronous ASR task surface."""

from __future__ import annotations

from stabledge_mh.config.asr_constants import ASR_TASK_QUEUE_FULL_MESSAGE
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException

_HTTP_BAD_REQUEST = 400
_HTTP_NOT_FOUND = 404
_HTTP_SERVICE_UNAVAILABLE = 503


class AsrTaskNotFoundException(AppBaseException):
    """Unknown task id, or a task owned by another company (HTTP 404)."""

    def __init__(self, task_id: str) -> None:
        """
        :param task_id: task id requested by the caller.
        """
        super().__init__(
            code=ErrorCodeEnum.ASR_TASK_NOT_FOUND.value,
            message=f"任务 {task_id} 不存在",
            status_code=_HTTP_NOT_FOUND,
        )


class AsrTaskNotCancellableException(AppBaseException):
    """Cancel requested for a task that is no longer ``waiting`` (HTTP 400)."""

    def __init__(self, task_id: str, current_status: str) -> None:
        """
        :param task_id: task id requested by the caller.
        :param current_status: wire value of the task's current status.
        """
        super().__init__(
            code=ErrorCodeEnum.VALIDATION_ERROR.value,
            message=(
                f"任务 {task_id} 当前状态为 {current_status}，无法取消（仅 waiting 状态可取消）"
            ),
            status_code=_HTTP_BAD_REQUEST,
        )


class AsrTaskQueueFullException(AppBaseException):
    """This process already queues the maximum tasks for the model (HTTP 503).

    The limit is the model's slots in this process times
    ``ASR_TASK_QUEUE_LIMIT_PER_SLOT``; nothing is saved or recorded for the refused submit.
    """

    def __init__(self) -> None:
        super().__init__(
            code=ErrorCodeEnum.ASR_TASK_QUEUE_FULL.value,
            message=ASR_TASK_QUEUE_FULL_MESSAGE,
            status_code=_HTTP_SERVICE_UNAVAILABLE,
        )


class AsrUpstreamTransientException(RetryableProviderException):
    """The upstream did not process the call (connect failure, HTTP 429 / 502 / 503).

    The task service calls the same row again a few times before moving on to
    the next row. Code,
    message and ``upstream_error`` are those of a plain retryable failure.
    """


__all__ = [
    "AsrTaskNotCancellableException",
    "AsrTaskNotFoundException",
    "AsrTaskQueueFullException",
    "AsrUpstreamTransientException",
]
