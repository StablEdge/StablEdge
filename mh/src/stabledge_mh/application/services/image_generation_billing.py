"""Billing / failure-audit helpers for ``ImageGenerationApplicationService``.

This module owns:

* The success-path billing failure log
  (:func:`log_billing_persistence_error`) emitted when
  ``create_image_record`` raises *after* OSS persistence already
  produced a hub-owned object.
* The post-parse usage anomaly warnings
  (:func:`log_image_usage_anomalies`): ``image_usage_text_output_nonzero``
  and ``image_usage_output_details_mismatch``, emitted once per
  successful call from the orchestrator instead of in every adapter.
* The best-effort failure-audit write
  (:func:`record_failure`) plus the structured log it emits when the
  audit row itself cannot be persisted
  (:func:`log_record_failure_persistence_error`).

Identity contract (post-P1.5): the billing identity triple is read
straight from ``command.billing_identity``, a frozen
:class:`app.domain.models.caller_identity.BillingIdentity` value
object populated upstream by
:func:`app.api.dependencies.request_identity.get_billing_identity`
from validated HTTP headers. The legacy body-``user`` parse-or-``None``
fallback was removed -- the request-body ``user`` field is an OpenAI-
compatible opaque end-user string and intentionally does NOT influence
``multimedia_usage.user_uuid`` anymore.

Extracted in P1-3 so the orchestrator file stays focused on the
credential loop and the billing observability primitives are
unit-testable in isolation.
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.application.commands.image_generation_create_command import (
    ImageGenerationCreateCommand,
)
from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.models.image_generation_result import ImageUsage
from stabledge_mh.domain.models.image_model_config import ImageModelConfig
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.repo.image_usage_billing_repository import ImageUsageBillingRepository

logger = get_logger(IMAGE_GENERATION_LOGGER)

# Stable, grep-able event names (first token of the log message).
EVENT_TEXT_OUTPUT_NONZERO: str = "image_usage_text_output_nonzero"
EVENT_OUTPUT_DETAILS_MISMATCH: str = "image_usage_output_details_mismatch"

# 0.4.5: ``request_params`` key / message marker for failures where the
# upstream may already have processed (and billed) the request.
UPSTREAM_MAY_HAVE_BILLED_FLAG: str = "upstream_may_have_billed"
# ``multimedia_usage.error_message`` storage cap.
_FAILURE_MESSAGE_MAX_CHARS: int = 1000


def output_details_mismatch(usage: ImageUsage) -> bool:
    """Return ``True`` when the reported output detail counters disagree
    with ``output_tokens``.

    Only evaluated when the provider reported token usage and at least
    one ``output_tokens_details`` counter (``image_tokens`` /
    ``text_tokens``); an absent counter counts as ``0``. Billing is not
    affected (the parser already folds the gap into the image-output
    axis) -- this only drives the diagnostics warning.
    """
    if not usage.token_usage_reported:
        return False
    image_detail = usage.output_detail_image_tokens
    text_detail = usage.output_detail_text_tokens
    if image_detail is None and text_detail is None:
        return False
    return (image_detail or 0) + (text_detail or 0) != int(usage.output_tokens or 0)


def log_image_usage_anomalies(
    *,
    command: ImageGenerationCreateCommand,
    provider: str,
    model: ImageModelConfig,
    usage: ImageUsage,
) -> None:
    """Emit WARNING lines for unusual output token usage (0.4.5).

    * ``image_usage_text_output_nonzero`` -- the provider billed text
      output tokens next to the image (``text_output_tokens > 0``); the
      text-output axis is priced separately.
    * ``image_usage_output_details_mismatch`` --
      ``output_tokens_details.image_tokens + text_tokens != output_tokens``
      (see :func:`output_details_mismatch`).

    Called once from the provider-neutral success path, right after the
    adapter parsed the response, so adapters never duplicate it. Only
    counters and correlation ids are logged -- never the prompt, images
    or credentials.
    """
    if int(usage.text_output_tokens or 0) > 0:
        logger.warning(
            EVENT_TEXT_OUTPUT_NONZERO + " provider=%s model_id=%s provider_model=%s "
            "text_output_tokens=%d image_output_tokens=%d output_tokens=%d "
            "trace_id=%s request_id=%s task_id=%s",
            provider,
            command.model_id,
            model.provider_model_name,
            int(usage.text_output_tokens or 0),
            int(usage.image_output_tokens or 0),
            int(usage.output_tokens or 0),
            command.trace_id,
            command.request_id,
            command.task_id,
        )
    if output_details_mismatch(usage):
        logger.warning(
            EVENT_OUTPUT_DETAILS_MISMATCH + " provider=%s model_id=%s provider_model=%s "
            "output_tokens=%d image_tokens=%s text_tokens=%s "
            "billed_image_output_tokens=%d billed_text_output_tokens=%d "
            "trace_id=%s request_id=%s task_id=%s",
            provider,
            command.model_id,
            model.provider_model_name,
            int(usage.output_tokens or 0),
            usage.output_detail_image_tokens,
            usage.output_detail_text_tokens,
            int(usage.image_output_tokens or 0),
            int(usage.text_output_tokens or 0),
            command.trace_id,
            command.request_id,
            command.task_id,
        )


async def record_failure(
    *,
    repository: ImageUsageBillingRepository,
    command: ImageGenerationCreateCommand,
    model: ImageModelConfig,
    endpoint_kind: str,
    error_code: str,
    error_message: str,
    attempt_no: int,
    http_status_code: int | None,
    upstream_may_have_billed: bool = False,
) -> None:
    """Best-effort failure record. Swallow any persistence error so the
    application service still surfaces the original provider error to
    the caller; observability is not a request-blocker.

    The billing identity triple is forwarded verbatim from
    ``command`` so success and failure audit rows carry the same
    ``user_uuid`` / ``company_uuid`` / ``caller_service`` shape.

    :param upstream_may_have_billed: 0.4.5 -- ``True`` when the failed
        call may have been delivered upstream (``PROVIDER_TIMEOUT``).
        The flag is stored in ``request_params`` and appended to the
        error message so reconciliation can find possibly-billed rows.
    """
    request_params: dict[str, Any] = {
        "prompt_chars": len(command.prompt),
        "n": command.n,
        "size": command.size,
        "quality": command.quality,
        "aspect_ratio": command.aspect_ratio,
        "image_inputs_count": len(command.image_urls),
        "response_format": command.response_format,
    }
    if upstream_may_have_billed:
        request_params[UPSTREAM_MAY_HAVE_BILLED_FLAG] = True
        suffix = f" | {UPSTREAM_MAY_HAVE_BILLED_FLAG}=true"
        error_message = error_message[: _FAILURE_MESSAGE_MAX_CHARS - len(suffix)] + suffix
    try:
        await repository.create_failure_record(
            trace_id=command.trace_id,
            request_id=command.request_id,
            provider=model.provider.value,
            model_id=command.model_id,
            provider_model=model.provider_model_name,
            endpoint_kind=endpoint_kind,
            error_code=error_code,
            error_message=error_message[:_FAILURE_MESSAGE_MAX_CHARS],
            attempt_no=attempt_no,
            request_params=request_params,
            user_uuid=command.billing_identity.user_uuid,
            company_uuid=command.billing_identity.company_uuid,
            caller_service=command.billing_identity.caller_service,
            http_status_code=http_status_code,
        )
    except Exception as exc:
        # The original provider error has already been raised to the
        # caller; this log line is the only operational signal that a
        # failure-audit row was NOT persisted. Without ``exc_info`` /
        # ``exception_type`` the line is unactionable, so dropping the
        # stack here historically hid recurring repository bugs.
        log_record_failure_persistence_error(
            command=command,
            model=model,
            endpoint_kind=endpoint_kind,
            error_code=error_code,
            attempt_no=attempt_no,
            exc=exc,
        )


def log_billing_persistence_error(
    *,
    command: ImageGenerationCreateCommand,
    model: ImageModelConfig,
    endpoint_kind: str,
    oss_record_id: str | None,
    oss_persisted: bool,
    exc: BaseException,
) -> None:
    """Structured ``ERROR`` log emitted when the ``multimedia_usage``
    audit row could not be persisted on the success path.

    Two log shapes share one helper because the request-correlation
    context (``trace_id``, ``request_id``, ``provider``,
    ``provider_model``, ``exception_type``, ``exc_info``) is identical
    in both cases; only the operational severity / remediation
    instruction differ:

    * ``oss_persisted=True``:
      OSS object was already written upstream and the audit row is
      now missing. This is the short-term compensation
      entry point -- ops needs to
      manually reconcile the orphan OSS bytes against the missing
      ``multimedia_usage`` row, with ``oss_record_id`` as the only
      handle.
    * ``oss_persisted=False``:
      OSS persistence is not wired for this service instance (e.g.
      :class:`ImageOssPersistService` is not injected). There is no
      hub-owned OSS object to reconcile; the log line is purely a
      persistence layer outage signal. Conflating it with the
      "OSS-orphan" shape would noisily page on-call for backends that
      do not persist provider responses into hub OSS.

    Two stable message prefixes keep grep / alert rules separable:

    * ``image_usage create_image_record persistence raised after OSS persist``
    * ``image_usage create_image_record persistence raised (OSS persist disabled)``

    The application service re-raises the original exception after
    logging so the caller is informed the request did not complete;
    we deliberately do NOT swallow here because a silent success with
    no audit row is the worst-case outcome on both branches.
    """
    if oss_persisted:
        message = (
            "image_usage create_image_record persistence raised after "
            "OSS persist; OSS object remains alive while multimedia_usage "
            "row is missing -- manual reconciliation required "
            "endpoint=%s provider=%s provider_model=%s "
            "oss_record_id=%s trace_id=%s request_id=%s exception_type=%s"
        )
    else:
        # OSS persist was either disabled or not invoked for this
        # call, so there are no orphan storage bytes to reconcile.
        # Keep the field shape (oss_record_id=None) so log shippers
        # do not need branch-specific parsing.
        message = (
            "image_usage create_image_record persistence raised "
            "(OSS persist disabled); no OSS object to reconcile, request "
            "still failed because the audit row could not be written "
            "endpoint=%s provider=%s provider_model=%s "
            "oss_record_id=%s trace_id=%s request_id=%s exception_type=%s"
        )
    logger.error(
        message,
        endpoint_kind,
        model.provider.value,
        model.provider_model_name,
        oss_record_id,
        command.trace_id,
        command.request_id,
        type(exc).__name__,
        exc_info=True,
    )


def log_record_failure_persistence_error(
    *,
    command: ImageGenerationCreateCommand,
    model: ImageModelConfig,
    endpoint_kind: str,
    error_code: str,
    attempt_no: int,
    exc: BaseException,
) -> None:
    """Structured log emitted when failure-audit persistence itself raises.

    Centralised so the production code, tests, and any future metric
    counter / alert sink share one definition of "the audit row could
    not be written". Behaviour today is intentionally minimal -- a
    structured ``WARNING`` with full stack -- but everything that needs
    to fan out (metric counter, dead-letter queue, ops alert) lives
    behind this single call site.
    """
    logger.warning(
        "image_usage failure-record persistence raised; ignoring "
        "to avoid masking the original provider error "
        "endpoint=%s provider=%s provider_model=%s error_code=%s "
        "attempt_no=%d trace_id=%s request_id=%s exception_type=%s",
        endpoint_kind,
        model.provider.value,
        model.provider_model_name,
        error_code,
        attempt_no,
        command.trace_id,
        command.request_id,
        type(exc).__name__,
        exc_info=True,
    )


__all__ = [
    "EVENT_OUTPUT_DETAILS_MISMATCH",
    "EVENT_TEXT_OUTPUT_NONZERO",
    "log_billing_persistence_error",
    "log_image_usage_anomalies",
    "log_record_failure_persistence_error",
    "output_details_mismatch",
    "record_failure",
]
