import json as _json
from dataclasses import replace
from datetime import datetime
from typing import AsyncIterator

from stabledge_mh.application.commands.responses_create_command import ResponsesCreateCommand
from stabledge_mh.application.max_tokens_retry import (
    KeyAttemptQueue,
    model_max_tokens_retry,
    within_learned_limit,
)
from stabledge_mh.application.pricing_context_payloads import responses_context_payload
from stabledge_mh.application.services.context_length_failover import (
    context_length_exceeded_exception,
    estimated_context_tokens,
)
from stabledge_mh.application.services.model_callability_application_service import (
    ModelCallabilityService,
)
from stabledge_mh.application.services.responses_mcp_tool_orchestration_service import (
    MCP_CONTINUATION_PREVIOUS_RESPONSE_ID,
    ResponsesMcpToolOrchestrationService,
)
from stabledge_mh.application.services.stream_usage_rewriter import rewrite_sse_usage
from stabledge_mh.application.services.text_usage_billing import (
    build_pricing_response,
    capture_billing_at_utc,
    ensure_text_model_billable,
    record_failed_attempt_usage,
    record_text_usage,
)
from stabledge_mh.application.services.upstream_quota_failover import (
    exhausted_failover_exception,
    record_quota_exhausted,
)
from stabledge_mh.config.constants import ENDPOINT_RESPONSES
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import (
    ContextLengthExceededException,
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.openai_responses_request import OpenAIResponsesRequest
from stabledge_mh.domain.models.openai_responses_result import OpenAIResponsesResult
from stabledge_mh.domain.models.openai_responses_stream_result import (
    OpenAIResponsesStreamResult,
)
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.base import BaseResponsesAdapter
from stabledge_mh.providers.llm.upstream_error_text import log_with_upstream_detail
from stabledge_mh.repo.usage_billing_record_repository import UsageBillingRecordRepository
from stabledge_mh.services.api_key_selector import ApiKeySelector
from stabledge_mh.services.credential_resolver import CredentialResolver
from stabledge_mh.services.dedicated_access_guard import DedicatedAccessGuard
from stabledge_mh.services.model_registry_service import ModelRegistryService, RegisteredModel
from stabledge_mh.services.provider_adapter_router import ProviderAdapterRouter
from stabledge_mh.services.provider_endpoint_url_resolver import credential_for_endpoint
from stabledge_mh.services.text_pricing_calculator import TextPricingCalculator, TextPricingRequestContext
from stabledge_mh.services.text_pricing_keys import STREAM_EVENT_TYPE_PRICING
from stabledge_mh.services.upstream_attempt_limits import limit_key_attempts

logger = get_logger("model_hub.responses")

_TYPE_KEY = "type"


class ResponsesApplicationService:
    def __init__(
        self,
        model_registry_service: ModelRegistryService,
        api_key_selector: ApiKeySelector,
        provider_adapter_router: ProviderAdapterRouter,
        usage_billing_repository: UsageBillingRecordRepository,
        text_pricing_calculator: TextPricingCalculator | None = None,
        credential_resolver: CredentialResolver | None = None,
        model_callability_service: ModelCallabilityService | None = None,
        mcp_tool_orchestration_service: ResponsesMcpToolOrchestrationService | None = None,
    ) -> None:
        """Initialize the Responses API application service."""
        self._model_registry_service = model_registry_service
        self._api_key_selector = api_key_selector
        self._provider_adapter_router = provider_adapter_router
        self._usage_billing_repository = usage_billing_repository
        self._text_pricing_calculator = text_pricing_calculator
        self._credential_resolver = credential_resolver or CredentialResolver(
            api_key_selector, DedicatedAccessGuard(None)
        )
        self._model_callability_service = model_callability_service
        self._mcp_tool_orchestration_service = mcp_tool_orchestration_service

    async def create(self, command: ResponsesCreateCommand) -> OpenAIResponsesResult:
        """Execute one non-streaming Responses completion."""
        billing_at_utc = capture_billing_at_utc()
        model = await self._model_registry_service.get_model_config(command.model)
        await self._require_callable(model, command.principal, billing_at_utc)
        pricing_context = await ensure_text_model_billable(
            calculator=self._text_pricing_calculator,
            model=model,
            billing_at_utc=billing_at_utc,
            context_payload=responses_context_payload(command),
        )
        keys = await self._credential_resolver.resolve(
            model,
            company_uuid=command.principal.company_uuid,
            endpoint=ENDPOINT_RESPONSES,
            at_utc=billing_at_utc,
        )
        adapter = self._provider_adapter_router.route_responses(
            model.provider, runtime=model.runtime
        )
        openai_responses_request = self._build_openai_responses_request(command, model)
        relay_context = self._build_relay_context(command, model)

        async def invoke_model(
            *,
            input_payload: str | list[dict],
            instructions: str | None,
            previous_response_id: str | None,
            tools: list[dict],
            tool_choice: str | dict | None,
        ) -> OpenAIResponsesResult:
            request = replace(
                openai_responses_request,
                input=input_payload,
                instructions=instructions,
                previous_response_id=previous_response_id,
                tools=tools,
                tool_choice=tool_choice,
                stream=False,
            )
            return await self._invoke_provider(
                command=command,
                model=model,
                keys=keys,
                adapter=adapter,
                request=request,
                relay_context=relay_context,
                billing_at_utc=billing_at_utc,
                pricing_context=pricing_context,
            )

        if command.mcp is not None:
            if self._mcp_tool_orchestration_service is None:
                raise ProviderException(
                    message="MCP service is not configured",
                    code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
                )
            return await self._mcp_tool_orchestration_service.run(
                options=command.mcp,
                input_payload=command.input,
                instructions=command.instructions,
                previous_response_id=command.previous_response_id,
                invoke_model=invoke_model,
                trace_id=command.trace_id,
                request_id=command.request_id,
                continuation_mode=getattr(
                    adapter,
                    "mcp_continuation_mode",
                    MCP_CONTINUATION_PREVIOUS_RESPONSE_ID,
                ),
            )

        return await invoke_model(
            input_payload=command.input,
            instructions=command.instructions,
            previous_response_id=command.previous_response_id,
            tools=command.tools or [],
            tool_choice=command.tool_choice,
        )

    async def _record_failed_attempt(
        self,
        exc: NonRetryableProviderException | RetryableProviderException,
        *,
        command: ResponsesCreateCommand,
        model: RegisteredModel,
        billing_at_utc: datetime,
        pricing_context: TextPricingRequestContext | None,
    ) -> None:
        """Record the usage a failed attempt already paid for (no-op without usage)."""
        await record_failed_attempt_usage(
            exc=exc,
            repository=self._usage_billing_repository,
            calculator=self._text_pricing_calculator,
            trace_id=command.trace_id,
            request_id=command.request_id,
            provider=model.provider.value,
            model_id=command.model,
            model=model,
            input_tokens_include_cache=True,
            billing_at_utc=billing_at_utc,
            pricing_context=pricing_context,
        )

    @staticmethod
    def _context_length_overflow(
        exc: BaseException,
        *,
        command: ResponsesCreateCommand,
        model: RegisteredModel,
        pricing_context: TextPricingRequestContext | None,
    ) -> ContextLengthExceededException | None:
        """``CONTEXT_LENGTH_EXCEEDED`` form of a provider failure (``None`` otherwise)."""
        return context_length_exceeded_exception(
            exc,
            model_id=command.model,
            context_window_tokens=getattr(model, "context_window_tokens", None),
            estimated_tokens=estimated_context_tokens(pricing_context),
            provider=model.provider.value,
            trace_id=command.trace_id,
            request_id=command.request_id,
        )

    @staticmethod
    def _max_tokens_retry_request(
        exc: BaseException,
        *,
        command: ResponsesCreateCommand,
        model: RegisteredModel,
        request: OpenAIResponsesRequest,
        stream: bool,
    ) -> OpenAIResponsesRequest | None:
        """The request for the single retry after an upstream ``max_output_tokens`` rejection.

        Only a value that was sent can be lowered; the field is optional here.
        """
        sent = request.max_output_tokens
        retry = model_max_tokens_retry(exc, sent=sent, model_id=command.model)
        if retry is None:
            return None
        logger.warning(
            "upstream rejected max_output_tokens, retrying once endpoint=responses stream=%s "
            "provider=%s model=%s sent_max_tokens=%s retry_max_tokens=%s reason=%s "
            "trace_id=%s request_id=%s",
            str(stream).lower(),
            model.provider.value,
            command.model,
            sent,
            retry.max_tokens,
            retry.reason.value,
            command.trace_id,
            command.request_id,
        )
        return replace(request, max_output_tokens=retry.max_tokens)

    async def _invoke_provider(
        self,
        *,
        command: ResponsesCreateCommand,
        model: RegisteredModel,
        keys: list[ProviderCredential],
        adapter: BaseResponsesAdapter,
        request: OpenAIResponsesRequest,
        relay_context: RelayContext,
        billing_at_utc: datetime,
        pricing_context: TextPricingRequestContext | None,
    ) -> OpenAIResponsesResult:
        """Run one Responses model turn, fail over keys, and bill it immediately."""
        last_retryable_error: RetryableProviderException | None = None
        max_tokens_retried = False
        # At most MAX_KEY_ATTEMPTS_PER_REQUEST keys per model call (retry
        # amplification guard; see app.config.constants). A ``max_output_tokens``
        # rejection re-queues the same key once (P-040d).
        key_queue = KeyAttemptQueue(limit_key_attempts(keys))
        for credential in key_queue:
            try:
                responses_credential = credential_for_endpoint(credential, ENDPOINT_RESPONSES)
                logger.info(
                    "provider call start endpoint=responses stream=false provider=%s model=%s key_id=%s base_url=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    model.provider_model_name,
                    responses_credential.key_id,
                    responses_credential.base_url,
                    command.trace_id,
                    command.request_id,
                )
                result = await adapter.generate_responses(
                    request=request,
                    relay_context=relay_context,
                    credential=responses_credential,
                )
                await record_text_usage(
                    repository=self._usage_billing_repository,
                    calculator=self._text_pricing_calculator,
                    trace_id=command.trace_id,
                    request_id=command.request_id,
                    provider=result.provider,
                    model_id=command.model,
                    model=model,
                    usage=result.usage,
                    input_tokens_include_cache=True,
                    billing_at_utc=billing_at_utc,
                    pricing_context=pricing_context,
                )
                logger.info(
                    "provider call success endpoint=responses stream=false provider=%s model=%s key_id=%s base_url=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    model.provider_model_name,
                    responses_credential.key_id,
                    responses_credential.base_url,
                    command.trace_id,
                    command.request_id,
                )
                return result
            except NonRetryableProviderException as exc:
                overflow = self._context_length_overflow(
                    exc, command=command, model=model, pricing_context=pricing_context
                )
                failure = overflow or exc
                log_with_upstream_detail(
                    logger.warning,
                    exc,
                    "provider call non-retryable endpoint=responses stream=false provider=%s model=%s key_id=%s code=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    model.provider_model_name,
                    credential.key_id,
                    exc.code,
                    command.trace_id,
                    command.request_id,
                )
                await self._record_failed_attempt(
                    exc,
                    command=command,
                    model=model,
                    billing_at_utc=billing_at_utc,
                    pricing_context=pricing_context,
                )
                retried = None
                if not max_tokens_retried:
                    retried = self._max_tokens_retry_request(
                        exc, command=command, model=model, request=request, stream=False
                    )
                if retried is not None:
                    max_tokens_retried = True
                    request = retried
                    key_queue.repeat_current()
                    continue
                raise ProviderException(
                    message=failure.message,
                    code=ErrorCodeEnum(failure.code),
                    status_code=failure.status_code,
                    # Only the overflow carries its diagnostic keys to callers.
                    upstream_error=overflow.upstream_error if overflow is not None else None,
                ) from failure
            except RetryableProviderException as exc:
                log_with_upstream_detail(
                    logger.warning,
                    exc,
                    "provider call retryable endpoint=responses stream=false provider=%s model=%s key_id=%s code=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    model.provider_model_name,
                    credential.key_id,
                    exc.code,
                    command.trace_id,
                    command.request_id,
                )
                await self._record_failed_attempt(
                    exc,
                    command=command,
                    model=model,
                    billing_at_utc=billing_at_utc,
                    pricing_context=pricing_context,
                )
                retried = None
                if not max_tokens_retried:
                    retried = self._max_tokens_retry_request(
                        exc, command=command, model=model, request=request, stream=False
                    )
                if retried is not None:
                    max_tokens_retried = True
                    request = retried
                    key_queue.repeat_current()
                    continue
                # An oversized payload fails on every key: stop before failover.
                overflow = self._context_length_overflow(
                    exc, command=command, model=model, pricing_context=pricing_context
                )
                if overflow is not None:
                    raise ProviderException(
                        message=overflow.message,
                        code=ErrorCodeEnum(overflow.code),
                        status_code=overflow.status_code,
                        upstream_error=overflow.upstream_error,
                    ) from overflow
                last_retryable_error = exc
                record_quota_exhausted(
                    exc,
                    provider=model.provider.value,
                    model=command.model,
                    key_id=credential.key_id,
                    trace_id=command.trace_id,
                    request_id=command.request_id,
                )
                continue

        if last_retryable_error is not None:
            # Exhausted quota answers 503 (not the upstream 402); other codes unchanged.
            raise exhausted_failover_exception(
                last_retryable_error, include_upstream_error=False
            ) from last_retryable_error

        raise ProviderException(
            message="no available provider key after retry attempts",
            code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
        )

    async def create_stream(self, command: ResponsesCreateCommand) -> AsyncIterator[str]:
        """Execute one streaming Responses completion."""
        billing_at_utc = capture_billing_at_utc()
        model = await self._model_registry_service.get_model_config(command.model)
        await self._require_callable(model, command.principal, billing_at_utc)
        pricing_context = await ensure_text_model_billable(
            calculator=self._text_pricing_calculator,
            model=model,
            billing_at_utc=billing_at_utc,
            context_payload=responses_context_payload(command),
        )
        keys = await self._credential_resolver.resolve(
            model,
            company_uuid=command.principal.company_uuid,
            endpoint=ENDPOINT_RESPONSES,
            at_utc=billing_at_utc,
        )
        adapter = self._provider_adapter_router.route_responses(
            model.provider, runtime=model.runtime
        )
        openai_responses_request = self._build_openai_responses_request(command, model)
        relay_context = self._build_relay_context(command, model)

        if command.mcp is not None:
            if self._mcp_tool_orchestration_service is None:
                raise ProviderException(
                    message="MCP service is not configured",
                    code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
                )

            async def invoke_model_stream(
                *,
                input_payload: str | list[dict],
                instructions: str | None,
                previous_response_id: str | None,
                tools: list[dict],
                tool_choice: str | dict | None,
            ) -> OpenAIResponsesStreamResult:
                request = replace(
                    openai_responses_request,
                    input=input_payload,
                    instructions=instructions,
                    previous_response_id=previous_response_id,
                    tools=tools,
                    tool_choice=tool_choice,
                    stream=True,
                )
                return await self._invoke_provider_stream(
                    command=command,
                    model=model,
                    keys=keys,
                    adapter=adapter,
                    request=request,
                    relay_context=relay_context,
                    pricing_context=pricing_context,
                )

            async def record_mcp_turn_usage(usage: dict[str, int]) -> None:
                await record_text_usage(
                    repository=self._usage_billing_repository,
                    calculator=self._text_pricing_calculator,
                    trace_id=command.trace_id,
                    request_id=command.request_id,
                    provider=model.provider.value,
                    model_id=command.model,
                    model=model,
                    usage=usage,
                    input_tokens_include_cache=True,
                    billing_at_utc=billing_at_utc,
                    pricing_context=pricing_context,
                )

            stream_result = await self._mcp_tool_orchestration_service.run_stream(
                options=command.mcp,
                input_payload=command.input,
                instructions=command.instructions,
                previous_response_id=command.previous_response_id,
                invoke_model_stream=invoke_model_stream,
                record_usage=record_mcp_turn_usage,
                trace_id=command.trace_id,
                request_id=command.request_id,
                continuation_mode=getattr(
                    adapter,
                    "mcp_continuation_mode",
                    MCP_CONTINUATION_PREVIOUS_RESPONSE_ID,
                ),
            )

            async def _stream_mcp() -> AsyncIterator[str]:
                async for payload in stream_result.events:
                    yield f"data: {rewrite_sse_usage(payload, model.tokens_multiplier)}\n\n"
                usage_total = int(stream_result.usage.get("total_tokens", 0))
                if usage_total > 0 and self._text_pricing_calculator is not None:
                    aggregate_billing = await self._text_pricing_calculator.compute(
                        pricing_uuid=model.pricing_uuid,
                        model_id=command.model,
                        provider=model.provider.value,
                        provider_model=model.provider_model_name,
                        usage=stream_result.usage,
                        tokens_multiplier=model.tokens_multiplier,
                        tokens_price_adjustment_percent=model.tokens_price_adjustment_percent,
                        cost_token_pricing=model.cost_token_pricing,
                        at_utc=billing_at_utc,
                        request_context=pricing_context,
                    )
                    pricing_data = build_pricing_response(aggregate_billing)
                    yield f"data: {_json.dumps({_TYPE_KEY: STREAM_EVENT_TYPE_PRICING, STREAM_EVENT_TYPE_PRICING: pricing_data}, ensure_ascii=False)}\n\n"
                yield "data: [DONE]\n\n"

            return _stream_mcp()

        stream_result = await self._invoke_provider_stream(
            command=command,
            model=model,
            keys=keys,
            adapter=adapter,
            request=openai_responses_request,
            relay_context=relay_context,
            pricing_context=pricing_context,
        )

        async def _stream_and_record() -> AsyncIterator[str]:
            """Forward provider stream events and record normal single-turn usage."""
            billing = None
            try:
                async for payload in stream_result.events:
                    yield f"data: {rewrite_sse_usage(payload, model.tokens_multiplier)}\n\n"
            finally:
                usage_total = int(stream_result.usage.get("total_tokens", 0))
                if usage_total > 0:
                    billing = await record_text_usage(
                        repository=self._usage_billing_repository,
                        calculator=self._text_pricing_calculator,
                        trace_id=command.trace_id,
                        request_id=command.request_id,
                        provider=stream_result.provider,
                        model_id=command.model,
                        model=model,
                        usage=stream_result.usage,
                        input_tokens_include_cache=True,
                        billing_at_utc=billing_at_utc,
                        pricing_context=pricing_context,
                    )
            pricing_data = build_pricing_response(billing)
            if pricing_data is not None:
                yield f"data: {_json.dumps({_TYPE_KEY: STREAM_EVENT_TYPE_PRICING, STREAM_EVENT_TYPE_PRICING: pricing_data}, ensure_ascii=False)}\n\n"
            yield "data: [DONE]\n\n"

        return _stream_and_record()

    async def _invoke_provider_stream(
        self,
        *,
        command: ResponsesCreateCommand,
        model: RegisteredModel,
        keys: list[ProviderCredential],
        adapter: BaseResponsesAdapter,
        request: OpenAIResponsesRequest,
        relay_context: RelayContext,
        pricing_context: TextPricingRequestContext | None = None,
    ) -> OpenAIResponsesStreamResult:
        """Open one Responses stream with the same key failover as normal streams."""
        stream_result: OpenAIResponsesStreamResult | None = None
        last_retryable_error: RetryableProviderException | None = None
        max_tokens_retried = False
        key_queue = KeyAttemptQueue(limit_key_attempts(keys))
        for credential in key_queue:
            try:
                responses_credential = credential_for_endpoint(credential, ENDPOINT_RESPONSES)
                logger.info(
                    "provider call start endpoint=responses stream=true provider=%s model=%s key_id=%s base_url=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    model.provider_model_name,
                    responses_credential.key_id,
                    responses_credential.base_url,
                    command.trace_id,
                    command.request_id,
                )
                stream_result = await adapter.generate_responses_stream(
                    request=request,
                    relay_context=relay_context,
                    credential=responses_credential,
                )
                logger.info(
                    "provider call success endpoint=responses stream=true provider=%s model=%s key_id=%s base_url=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    model.provider_model_name,
                    responses_credential.key_id,
                    responses_credential.base_url,
                    command.trace_id,
                    command.request_id,
                )
                break
            except NonRetryableProviderException as exc:
                overflow = self._context_length_overflow(
                    exc, command=command, model=model, pricing_context=pricing_context
                )
                failure = overflow or exc
                log_with_upstream_detail(
                    logger.warning,
                    exc,
                    "provider call non-retryable endpoint=responses stream=true provider=%s model=%s key_id=%s code=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    model.provider_model_name,
                    credential.key_id,
                    exc.code,
                    command.trace_id,
                    command.request_id,
                )
                retried = None
                if not max_tokens_retried:
                    retried = self._max_tokens_retry_request(
                        exc, command=command, model=model, request=request, stream=True
                    )
                if retried is not None:
                    max_tokens_retried = True
                    request = retried
                    key_queue.repeat_current()
                    continue
                raise ProviderException(
                    message=failure.message,
                    code=ErrorCodeEnum(failure.code),
                    status_code=failure.status_code,
                    upstream_error=overflow.upstream_error if overflow is not None else None,
                ) from failure
            except RetryableProviderException as exc:
                retried = None
                if not max_tokens_retried:
                    retried = self._max_tokens_retry_request(
                        exc, command=command, model=model, request=request, stream=True
                    )
                if retried is not None:
                    max_tokens_retried = True
                    request = retried
                    key_queue.repeat_current()
                    continue
                overflow = self._context_length_overflow(
                    exc, command=command, model=model, pricing_context=pricing_context
                )
                if overflow is not None:
                    raise ProviderException(
                        message=overflow.message,
                        code=ErrorCodeEnum(overflow.code),
                        status_code=overflow.status_code,
                        upstream_error=overflow.upstream_error,
                    ) from overflow
                log_with_upstream_detail(
                    logger.warning,
                    exc,
                    "provider call retryable endpoint=responses stream=true provider=%s model=%s key_id=%s code=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    model.provider_model_name,
                    credential.key_id,
                    exc.code,
                    command.trace_id,
                    command.request_id,
                )
                last_retryable_error = exc
                record_quota_exhausted(
                    exc,
                    provider=model.provider.value,
                    model=command.model,
                    key_id=credential.key_id,
                    trace_id=command.trace_id,
                    request_id=command.request_id,
                )
                continue

        if stream_result is None:
            if last_retryable_error is not None:
                raise exhausted_failover_exception(
                    last_retryable_error, include_upstream_error=False
                ) from last_retryable_error
            raise ProviderException(
                message="no available provider key after retry attempts",
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )

        return stream_result

    async def _require_callable(self, model, principal, at_utc) -> None:
        if self._model_callability_service is None:
            return
        decision = await self._model_callability_service.evaluate_registered(
            model,
            principal=principal,
            at_utc=at_utc,
        )
        self._model_callability_service.require_callable(decision)

    def _build_openai_responses_request(
        self, command: ResponsesCreateCommand, model: RegisteredModel
    ) -> OpenAIResponsesRequest:
        """
        Merge command fields with model defaults into a provider request DTO.

        :param command: incoming application command.
        :param model: registry entry supplying default temperature and token limits.
        :return: ``OpenAIResponsesRequest`` for the adapter layer.
        """
        return OpenAIResponsesRequest(
            trace_id=command.trace_id,
            request_id=command.request_id,
            model=command.model,
            input=command.input,
            instructions=command.instructions,
            previous_response_id=command.previous_response_id,
            reasoning=command.reasoning,
            tools=command.tools,
            tool_choice=command.tool_choice,
            stream=command.stream,
            temperature=(
                command.temperature
                if command.temperature is not None
                else model.default_temperature
            )
            if model.supports_temperature_override
            else None,
            max_output_tokens=within_learned_limit(
                command.model, model.effective_max_tokens(command.max_output_tokens)
            ),
        )

    def _build_relay_context(
        self, command: ResponsesCreateCommand, model: RegisteredModel
    ) -> RelayContext:
        """
        Build relay metadata passed alongside each provider call.

        :param command: incoming application command (trace and model id).
        :param model: registry entry for provider routing and timeouts.
        :return: ``RelayContext`` for adapters and logging.
        """
        return RelayContext(
            trace_id=command.trace_id,
            request_id=command.request_id,
            model_id=command.model,
            provider=model.provider,
            provider_model=model.provider_model_name,
            timeout_seconds=model.timeout_seconds,
            supports_thinking=model.supports_thinking,
            supports_thinking_disabled=model.supports_thinking_disabled,
            thinking_forced=model.thinking_forced,
            default_thinking=model.default_thinking,
            thinking_efforts=list(model.thinking_efforts),
            supports_temperature=model.supports_temperature_override,
            sampling_policy=model.sampling_policy,
            tool_schema_policy=model.tool_schema_policy,
            thinking_switch=getattr(model, "thinking_switch", None),
            context_window_tokens=getattr(model, "context_window_tokens", None),
            wire_rules=getattr(model, "wire_rules", None),
        )
