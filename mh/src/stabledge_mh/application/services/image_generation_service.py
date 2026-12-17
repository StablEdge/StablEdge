"""Image generation / edit application service.

This module owns the orchestrator for ``POST /v1/image/generations``
and ``POST /v1/image/edits``. The reusable plumbing lives in sibling
modules under :mod:`app.application.services` so the orchestrator
file stays focused on the credential failover loop:

* :mod:`app.application.services.image_generation_mode` -- mode
  resolution / validation.
* :mod:`app.application.services.image_generation_oss` -- OSS URL
  projection (``apply_oss_urls``).
* :mod:`app.application.services.image_generation_billing` --
  success/failure billing & audit logging helpers.
* :mod:`app.application.services.image_generation_retry` -- public
  vendor-neutral message catalogue used when mapping the loop's
  outcome into a :class:`ProviderException`.
"""

import json
from typing import Any

from fastapi import status

from stabledge_mh.application.commands.image_generation_create_command import (
    ImageGenerationCreateCommand,
)
from stabledge_mh.application.services.image_generation_billing import (
    log_billing_persistence_error,
    log_image_usage_anomalies,
    record_failure,
)
from stabledge_mh.application.services.image_generation_mode import (
    resolve_effective_mode,
    validate_request_mode,
)
from stabledge_mh.application.services.image_generation_oss import apply_oss_urls
from stabledge_mh.application.services.image_generation_retry import (
    public_provider_error_message,
)
from stabledge_mh.config.constants import (
    ENDPOINT_IMAGE_EDIT,
    ENDPOINT_IMAGE_GENERATION,
    IMAGE_CONSTRAINT_BACKGROUND_VALUES_KEY,
    IMAGE_CONSTRAINT_OUTPUT_FORMAT_VALUES_KEY,
    IMAGE_GENERATION_LOGGER,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.feature_type_enum import FeatureTypeEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    ProviderTimeoutException,
    RetryableProviderException,
)
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_generation_request import ImageGenerationRequest
from stabledge_mh.domain.models.image_generation_result import (
    ImageGenerationResult,
    ImageUsage,
)
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.infra.rate_limit.rate_limiter import (
    RateLimiter,
    RateLimitExceededError,
)
from stabledge_mh.repo.image_usage_billing_repository import ImageUsageBillingRepository
from stabledge_mh.services.image_api_key_selector import ImageApiKeySelector
from stabledge_mh.services.image_model_registry_service import ImageModelRegistryService
from stabledge_mh.services.image_oss_persist_service import ImageOssPersistService
from stabledge_mh.services.image_provider_adapter_router import ImageProviderAdapterRouter
from stabledge_mh.services.provider_endpoint_url_resolver import credential_for_endpoint

logger = get_logger(IMAGE_GENERATION_LOGGER)


_UPSTREAM_ERROR_LOG_MAX_CHARS = 1500

# 0.4.5 grep-able event name (first token of the WARNING line) emitted
# when a provider call fails with ``PROVIDER_TIMEOUT``.
EVENT_IMAGE_PROVIDER_TIMEOUT: str = "image_provider_timeout"


def _log_provider_timeout(
    *,
    command: ImageGenerationCreateCommand,
    model: Any,
    key_id: str,
    exc: ProviderTimeoutException,
) -> None:
    """Emit the ``image_provider_timeout`` WARNING (no key failover follows)."""
    logger.warning(
        EVENT_IMAGE_PROVIDER_TIMEOUT + " trace_id=%s request_id=%s task_id=%s "
        "provider=%s model_id=%s provider_model=%s key_id=%s elapsed=%s timeout=%s "
        "upstream_may_have_billed=true",
        command.trace_id,
        command.request_id,
        command.task_id,
        model.provider.value,
        command.model_id,
        model.provider_model_name,
        key_id,
        _format_seconds(exc.elapsed_seconds),
        _format_seconds(exc.timeout_seconds),
    )


def _format_seconds(value: float | None) -> str:
    return "unknown" if value is None else f"{value:.2f}s"


def _validate_output_options(*, model: Any, background: str, output_format: str) -> None:
    constraints = model.constraints or {}
    background_values = constraints.get(IMAGE_CONSTRAINT_BACKGROUND_VALUES_KEY) or []
    output_format_values = constraints.get(IMAGE_CONSTRAINT_OUTPUT_FORMAT_VALUES_KEY) or []
    if background != "auto" and background not in background_values:
        raise ValidationException(
            f"background={background!r} is not supported by image model {model.model_id}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )
    if output_format != "auto" and output_format not in output_format_values:
        raise ValidationException(
            f"output_format={output_format!r} is not supported by image model {model.model_id}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )


def _compact_upstream_error(upstream_error: Any) -> str:
    """One-line JSON for logs; vendor diagnostics never reach the wire but must reach ops."""
    if not upstream_error:
        return "-"
    try:
        text = json.dumps(upstream_error, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        text = str(upstream_error)
    return text[:_UPSTREAM_ERROR_LOG_MAX_CHARS]


def _failure_record_message(exc: AppBaseException) -> str:
    """Audit-row message: hub message plus the vendor's own code / message.

    The failure ledger is internal (never returned to callers), so keeping the
    vendor text there is safe and is the only place it survives once the job
    row stores the vendor-neutral public message.
    """
    base = str(exc)
    if not exc.upstream_error:
        return base
    return f"{base} | upstream={_compact_upstream_error(exc.upstream_error)}"


class ImageGenerationApplicationService:
    """Application service orchestrating ``POST /v1/image/generations``.

    Mirrors the retry/failover loop of ``ChatCompletionsApplicationService``
    so that operators have a single mental model across capability domains:

    1. resolve the model from the registry (raises ``MODEL_NOT_FOUND``
       through ``ValidationException``);
    2. select credentials in priority order;
    3. resolve the image adapter for the model's provider (raises
       ``VALIDATION_ERROR`` when no adapter is registered);
    4. iterate keys: on ``NonRetryableProviderException`` re-raise as
       ``ProviderException``; on ``RetryableProviderException`` move on to
       the next key, remembering the last error;
    5. on success, write the per-call ledger snapshot to
       ``multimedia_usage`` (image-domain authoritative billing table,
       managed by :class:`ImageUsageBillingRepository`);
    6. on full exhaustion, surface the last retryable error or
       ``PROVIDER_KEY_UNAVAILABLE`` if no key was ever attempted.

    The image domain DOES NOT write to ``llm_text_usage``: that
    table is the LLM-domain text token ledger, and ``multimedia_usage``
    already covers every audit field image needs (provider, model,
    n_outputs, size, quality, mode, raw_usage verbatim, ledger
    snapshot, user snapshot, caller user_uuid, ...). Re-introducing a
    second write path would create dual-source-of-truth divergence on
    every call -- previously seen as schema mismatch crashes when the
    LLM table did not carry image-specific token columns. See
    ``app/repo/impl/sqlalchemy_image_usage_billing_repository.py`` and
    the per-provider ``ledger_calculator.py`` modules for the canonical
    image billing path.
    """

    def __init__(
        self,
        image_model_registry_service: ImageModelRegistryService,
        image_api_key_selector: ImageApiKeySelector,
        image_provider_adapter_router: ImageProviderAdapterRouter,
        image_usage_billing_repository: ImageUsageBillingRepository,
        image_oss_persist_service: ImageOssPersistService | None = None,
        image_rate_limiter: RateLimiter | None = None,
    ) -> None:
        """
        :param image_oss_persist_service: optional OSS persistence
            service. When ``None`` the application service skips both
            OSS upload and record write (the original behaviour);
            ``Settings.image_oss_persist_enabled`` controls whether the
            composition root supplies a real instance.
        :param image_rate_limiter: optional token-bucket rate
            limiter. When ``None`` the application service skips
            quota enforcement (treated as "infinite tokens"). Current
            production policy requires ``IMAGE_RATE_LIMIT_ENABLED=false``
            so provider / gateway quota is enforced outside model-hub;
            the composition root only supplies a limiter for local
            diagnostics or legacy limiter tests.
        """
        self._image_model_registry_service = image_model_registry_service
        self._image_api_key_selector = image_api_key_selector
        self._image_provider_adapter_router = image_provider_adapter_router
        self._image_usage_billing_repository = image_usage_billing_repository
        self._image_oss_persist_service = image_oss_persist_service
        self._image_rate_limiter = image_rate_limiter

    async def create(self, command: ImageGenerationCreateCommand) -> ImageGenerationResult:
        model = await self._image_model_registry_service.get_model_config(command.model_id)
        effective_mode = resolve_effective_mode(command=command, model=model)
        validate_request_mode(model=model, mode=effective_mode)
        _validate_output_options(
            model=model,
            background=command.background,
            output_format=command.output_format,
        )
        # Scope the credential pool to this logical model + provider
        # deployment. Two provider models under the same provider may
        # advertise distinct deployment URLs / tenants (Azure
        # deployments, relay tenants); the selector must restrict its
        # output to credentials registered for this specific model so
        # we never call ``model A``'s endpoint with ``model B``'s key.
        keys = await self._image_api_key_selector.select_keys(
            model.provider,
            model_id=command.model_id,
            provider_model_name=model.provider_model_name,
        )
        adapter = self._image_provider_adapter_router.route_image(model.provider)

        # Short-circuit BEFORE the rate-limit acquire when
        # the selector returned zero keys. The previous flow consumed a
        # token from the bucket only to fall through to a
        # ``PROVIDER_KEY_UNAVAILABLE`` response, which double-charged
        # the quota for misconfigured tenants and made provider-level
        # quota dashboards unreliable. The acquire is reached only when
        # at least one credential is available, matching how chat /
        # responses services budget retries.
        if not keys:
            raise ProviderException(
                message="no available provider key after retry attempts",
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )

        # Resolve the capability-derived names up front so the rate-limit
        # log + public error reflect the actual endpoint (``image_edit``
        # vs. ``image_generation``). The downstream success / failure
        # paths reuse the same locals further below.
        feature_type = (
            FeatureTypeEnum.IMAGE_EDIT
            if command.capability == RouteCapabilityEnum.IMAGE_EDIT
            else FeatureTypeEnum.IMAGE_GENERATION
        )
        endpoint_kind = feature_type.value
        endpoint_for_url = (
            ENDPOINT_IMAGE_EDIT
            if command.capability == RouteCapabilityEnum.IMAGE_EDIT
            else ENDPOINT_IMAGE_GENERATION
        )

        await self._enforce_rate_limit(command=command, model=model, endpoint_kind=endpoint_kind)

        domain_request = ImageGenerationRequest(
            trace_id=command.trace_id,
            request_id=command.request_id,
            model_id=command.model_id,
            prompt=command.prompt,
            image_urls=list(command.image_urls),
            aspect_ratio=command.aspect_ratio,
            size=command.size,
            quality=command.quality,
            background=command.background,
            output_format=command.output_format,
            mode=effective_mode,
            n=command.n,
            response_format=command.response_format,
            normalize_to_oss=command.normalize_to_oss,
            extra=dict(command.extra),
            user=command.user,
        )
        relay_context = RelayContext(
            trace_id=command.trace_id,
            request_id=command.request_id,
            model_id=command.model_id,
            provider=model.provider,
            provider_model=model.provider_model_name,
            timeout_seconds=model.timeout_seconds,
            capability=command.capability,
        )

        # P2 P2-2: edits resolve their own ``base_url`` via the
        # ``image_edit`` endpoint. ``credential_for_endpoint`` falls
        # back to the credential's default ``base_url`` when no
        # override is configured, so adapters that still share the
        # generation URL keep working unchanged.

        attempt_no = 0
        last_retryable_error: RetryableProviderException | None = None
        for credential in keys:
            attempt_no += 1
            try:
                image_credential = credential_for_endpoint(credential, endpoint_for_url)
                logger.info(
                    "provider call start endpoint=%s provider=%s "
                    "model=%s key_id=%s base_url=%s trace_id=%s request_id=%s",
                    endpoint_kind,
                    model.provider.value,
                    model.provider_model_name,
                    image_credential.key_id,
                    image_credential.base_url,
                    command.trace_id,
                    command.request_id,
                )
                result = await adapter.generate_image(
                    request=domain_request,
                    relay_context=relay_context,
                    credential=image_credential,
                )
                return await self._finish_success_path(
                    command=command,
                    model=model,
                    domain_request=domain_request,
                    feature_type=feature_type,
                    endpoint_kind=endpoint_kind,
                    image_credential=image_credential,
                    result=result,
                )
            except NonRetryableProviderException as exc:
                # 0.4.5: PROVIDER_TIMEOUT is non-retryable on purpose -- the
                # request may already be processed upstream, so the loop
                # stops here instead of trying the next credential.
                is_timeout = isinstance(exc, ProviderTimeoutException)
                if isinstance(exc, ProviderTimeoutException):
                    _log_provider_timeout(
                        command=command,
                        model=model,
                        key_id=credential.key_id,
                        exc=exc,
                    )
                logger.warning(
                    "provider call non-retryable endpoint=%s "
                    "provider=%s model=%s key_id=%s code=%s trace_id=%s "
                    "request_id=%s upstream_error=%s",
                    endpoint_kind,
                    model.provider.value,
                    model.provider_model_name,
                    credential.key_id,
                    exc.code,
                    command.trace_id,
                    command.request_id,
                    _compact_upstream_error(exc.upstream_error),
                )
                await record_failure(
                    repository=self._image_usage_billing_repository,
                    command=command,
                    model=model,
                    endpoint_kind=endpoint_kind,
                    error_code=exc.code,
                    error_message=_failure_record_message(exc),
                    attempt_no=attempt_no,
                    http_status_code=exc.status_code,
                    upstream_may_have_billed=is_timeout,
                )
                raise ProviderException(
                    message=public_provider_error_message(
                        ErrorCodeEnum(exc.code),
                    ),
                    code=ErrorCodeEnum(exc.code),
                    status_code=exc.status_code,
                    upstream_error=exc.upstream_error,
                ) from exc
            except RetryableProviderException as exc:
                logger.warning(
                    "provider call retryable endpoint=%s "
                    "provider=%s model=%s key_id=%s code=%s trace_id=%s "
                    "request_id=%s upstream_error=%s",
                    endpoint_kind,
                    model.provider.value,
                    model.provider_model_name,
                    credential.key_id,
                    exc.code,
                    command.trace_id,
                    command.request_id,
                    _compact_upstream_error(exc.upstream_error),
                )
                await record_failure(
                    repository=self._image_usage_billing_repository,
                    command=command,
                    model=model,
                    endpoint_kind=endpoint_kind,
                    error_code=exc.code,
                    error_message=_failure_record_message(exc),
                    attempt_no=attempt_no,
                    http_status_code=exc.status_code,
                )
                last_retryable_error = exc
                continue

        if last_retryable_error is not None:
            raise ProviderException(
                message=public_provider_error_message(
                    ErrorCodeEnum(last_retryable_error.code),
                ),
                code=ErrorCodeEnum(last_retryable_error.code),
                status_code=last_retryable_error.status_code,
                upstream_error=last_retryable_error.upstream_error,
            ) from last_retryable_error

        raise ProviderException(
            message="no available provider key after retry attempts",
            code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
        )

    async def _enforce_rate_limit(
        self,
        *,
        command: ImageGenerationCreateCommand,
        model,
        endpoint_kind: str,
    ) -> None:
        """Acquire a rate-limit token if a limiter is wired.

        Surfaces ``RateLimitExceededError`` as the public
        ``PROVIDER_RATE_LIMITED`` envelope; the warning log carries
        the full breakdown (bucket weight, retry-after) while the
        public message stays vendor-neutral.

        ``endpoint_kind`` flows in from the caller so both the log
        line and the public message describe the actual capability
        the request targeted (``image_generation`` or ``image_edit``).
        Before this argument existed, edit requests rejected by the
        quota produced an ``image_generation`` log + a "image
        generation request was rate-limited" message, which made
        the audit trail mislabel which capability the quota chopped.
        """
        if self._image_rate_limiter is None:
            return
        try:
            await self._image_rate_limiter.acquire(
                model.provider,
                weight=max(command.n, 1),
            )
        except RateLimitExceededError as exc:
            logger.warning(
                "provider call rate-limited endpoint=%s "
                "provider=%s model=%s n=%d weight=%d retry_after=%s "
                "trace_id=%s request_id=%s",
                endpoint_kind,
                model.provider.value,
                model.provider_model_name,
                command.n,
                exc.weight,
                f"{exc.retry_after_seconds:.3f}"
                if exc.retry_after_seconds is not None
                else "unknown",
                command.trace_id,
                command.request_id,
            )
            # Surface a stable, vendor-agnostic
            # message and the standardised ``Retry-After`` hint.
            # The previous string included provider name and bucket
            # weight, which leaked internal capacity planning to
            # callers. Operators still get the full breakdown via
            # the warning above (correlated through trace_id).
            retry_hint = (
                int(exc.retry_after_seconds + 0.5) if exc.retry_after_seconds is not None else None
            )
            # Edit-flow requests must read as "image edit request",
            # not "image generation request"; the capability name is
            # part of the public contract because clients parse it to
            # surface user-facing copy.
            capability_label = (
                "image edit"
                if endpoint_kind == FeatureTypeEnum.IMAGE_EDIT.value
                else "image generation"
            )
            public_message = f"{capability_label} request was rate-limited; please retry" + (
                f" after {retry_hint} seconds"
                if retry_hint is not None and retry_hint > 0
                else " after a short delay"
            )
            raise ProviderException(
                message=public_message,
                code=ErrorCodeEnum.PROVIDER_RATE_LIMITED,
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            ) from exc

    async def _finish_success_path(
        self,
        *,
        command: ImageGenerationCreateCommand,
        model,
        domain_request: ImageGenerationRequest,
        feature_type: FeatureTypeEnum,
        endpoint_kind: str,
        image_credential,
        result: ImageGenerationResult,
    ) -> ImageGenerationResult:
        """Run OSS persist + billing write + success log.

        Kept on the orchestrator (not in a sibling module) because the
        flow is intentionally linear: OSS must complete before billing
        so the audit row references the correct OSS ``record_id``, and
        billing failures need the ``oss_persisted`` flag from the prior
        step to pick the right log shape (see
        :func:`log_billing_persistence_error`).
        """
        usage = result.usage or ImageUsage(
            n_images=len(result.images),
            aspect_ratio=domain_request.aspect_ratio,
            size=domain_request.size,
            quality=domain_request.quality,
        )
        # Provider-neutral usage diagnostics (text-output axis, detail
        # vs total mismatch); adapters only parse, they never log this.
        log_image_usage_anomalies(
            command=command,
            provider=result.provider,
            model=model,
            usage=usage,
        )

        oss_persisted = False
        if self._image_oss_persist_service is not None:
            persist = await self._image_oss_persist_service.persist(
                request=domain_request,
                result=result,
                provider=model.provider,
                provider_model=model.provider_model_name,
            )
            result = apply_oss_urls(
                result=result,
                oss_urls=persist.image_oss_urls,
                thumbnail_oss_urls=persist.thumbnail_oss_urls,
                record_id=persist.record.record_id,
                keep_b64_json=False,
            )
            oss_persisted = True
            logger.info(
                "image_oss_persist success record_id=%s trace_id=%s oss_urls=%d b64_persisted=%s",
                persist.record.record_id,
                command.trace_id,
                len(persist.image_oss_urls),
                persist.b64_json_persisted,
            )

        # Single source of truth for billing numbers: the repository
        # computes (and persists) the major-unit snapshot once and
        # hands the projection back so the API response and
        # ``multimedia_usage`` row cannot drift. ``None`` is a
        # legitimate state (logging-only backend, calculator not
        # wired) and surfaces as ``pricing=None`` in the response
        # envelope.
        #
        # If OSS persistence already succeeded but the billing write
        # raises (PG transient failure, FK violation, ...), the OSS
        # object stays alive while ``multimedia_usage`` has no row --
        # a silent inflight split between storage and ledger. P0
        # short-term remediation: re-raise so the caller sees a
        # failure (no silent success), and emit a structured ``ERROR``
        # log carrying the OSS ``record_id`` plus request correlation
        # so ops can compensate by hand.
        # A future outbox / reconciliation job replaces this hand-off.
        try:
            result.pricing = await self._image_usage_billing_repository.create_image_record(
                trace_id=command.trace_id,
                request_id=command.request_id,
                provider=result.provider,
                model_id=command.model_id,
                model_uuid=model.uuid,
                provider_model=model.provider_model_name,
                usage=usage,
                user_uuid=command.billing_identity.user_uuid,
                company_uuid=command.billing_identity.company_uuid,
                caller_service=command.billing_identity.caller_service,
                feature_type=feature_type,
                task_id=command.task_id,
                pricing_lock=command.pricing_lock,
            )
        except Exception as exc:
            log_billing_persistence_error(
                command=command,
                model=model,
                endpoint_kind=endpoint_kind,
                oss_record_id=result.record_id,
                oss_persisted=oss_persisted,
                exc=exc,
            )
            raise
        logger.info(
            "provider call success endpoint=%s provider=%s "
            "model=%s key_id=%s n_images=%d trace_id=%s request_id=%s",
            endpoint_kind,
            model.provider.value,
            model.provider_model_name,
            image_credential.key_id,
            usage.n_images,
            command.trace_id,
            command.request_id,
        )
        return result
