from dataclasses import replace
from datetime import datetime

from stabledge_mh.application.commands.chat_completions_create_command import (
    ChatCompletionsCreateCommand,
)
from stabledge_mh.application.max_tokens_retry import (
    KeyAttemptQueue,
    model_max_tokens_retry,
    within_learned_limit,
)
from stabledge_mh.application.pricing_context_payloads import chat_context_payload
from stabledge_mh.application.services.context_length_failover import (
    context_length_exceeded_exception,
    estimated_context_tokens,
)
from stabledge_mh.application.services.mcp_tool_orchestration_service import McpToolOrchestrationService
from stabledge_mh.application.services.model_callability_application_service import (
    ModelCallabilityService,
)
from stabledge_mh.application.services.text_usage_billing import (
    capture_billing_at_utc,
    ensure_text_model_billable,
    record_failed_attempt_usage,
    record_text_usage,
)
from stabledge_mh.application.services.upstream_quota_failover import (
    exhausted_failover_exception,
    record_quota_exhausted,
)
from stabledge_mh.config.constants import ENDPOINT_CHAT_COMPLETIONS
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import (
    ContextLengthExceededException,
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.chat_completions_request import ChatCompletionsRequest
from stabledge_mh.domain.models.chat_completions_result import ChatCompletionsResult
from stabledge_mh.domain.models.message import Message
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.base import BaseTextAdapter
from stabledge_mh.providers.llm.upstream_error_text import log_with_upstream_detail
from stabledge_mh.repo.usage_billing_record_repository import UsageBillingRecordRepository
from stabledge_mh.services.api_key_selector import ApiKeySelector
from stabledge_mh.services.credential_resolver import CredentialResolver
from stabledge_mh.services.dedicated_access_guard import DedicatedAccessGuard
from stabledge_mh.services.model_registry_service import ModelRegistryService, RegisteredModel
from stabledge_mh.services.provider_adapter_router import ProviderAdapterRouter
from stabledge_mh.services.provider_endpoint_url_resolver import credential_for_endpoint
from stabledge_mh.services.text_pricing_calculator import TextPricingCalculator, TextPricingRequestContext
from stabledge_mh.services.upstream_attempt_limits import limit_key_attempts

logger = get_logger("model_hub.chat_completions")


class ChatCompletionsApplicationService:
    def __init__(
        self,
        model_registry_service: ModelRegistryService,
        api_key_selector: ApiKeySelector,
        provider_adapter_router: ProviderAdapterRouter,
        usage_billing_repository: UsageBillingRecordRepository,
        text_pricing_calculator: TextPricingCalculator | None = None,
        credential_resolver: CredentialResolver | None = None,
        model_callability_service: ModelCallabilityService | None = None,
        mcp_tool_orchestration_service: McpToolOrchestrationService | None = None,
    ) -> None:
        """
        Initialize the chat-completions application service.

        :param model_registry_service: service for resolving model configuration
            (provider, defaults, timeout, and provider model mapping).
        :param api_key_selector: service for selecting available credentials for
            a target provider.
        :param provider_adapter_router: router used to resolve the provider
            adapter implementation for request execution.
        :param usage_billing_repository: repository used to persist usage and
            billing records after successful provider calls.
        """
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

    async def create(self, command: ChatCompletionsCreateCommand) -> ChatCompletionsResult:
        """
        Execute the chat-completions use case for a single request.

        :param command: normalized application command carrying tracing metadata
            and chat generation inputs.
        :return: a ``ChatCompletionsResult`` produced by the selected provider adapter,
            including generated output and token usage.
        :raises ProviderException: raised when provider execution fails with a
            non-retryable error, all retryable attempts are exhausted, or no
            usable provider key is available.
        """
        billing_at_utc = capture_billing_at_utc()
        model = await self._model_registry_service.get_model_config(command.model_id)
        if self._model_callability_service is not None:
            decision = await self._model_callability_service.evaluate_registered(
                model,
                principal=command.principal,
                at_utc=billing_at_utc,
            )
            self._model_callability_service.require_callable(decision)
        pricing_context = await ensure_text_model_billable(
            calculator=self._text_pricing_calculator,
            model=model,
            billing_at_utc=billing_at_utc,
            context_payload=chat_context_payload(command),
        )
        keys = await self._credential_resolver.resolve(
            model,
            company_uuid=command.principal.company_uuid,
            endpoint=ENDPOINT_CHAT_COMPLETIONS,
            at_utc=billing_at_utc,
        )
        adapter = self._provider_adapter_router.route(model.provider, runtime=model.runtime)

        relay_context = RelayContext(
            trace_id=command.trace_id,
            request_id=command.request_id,
            model_id=command.model_id,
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

        initial_messages = [Message(role=m.role, content=m.content) for m in command.messages]

        async def invoke_model(
            messages: list[Message], tools: list[dict[str, object]]
        ) -> ChatCompletionsResult:
            request = ChatCompletionsRequest(
                trace_id=command.trace_id,
                request_id=command.request_id,
                model_id=command.model_id,
                messages=messages,
                temperature=(
                    (
                        command.temperature
                        if command.temperature is not None
                        else model.default_temperature
                    )
                    if model.supports_temperature_override
                    else None
                ),
                max_tokens=within_learned_limit(
                    command.model_id, model.effective_max_tokens(command.max_tokens)
                ),
                tools=tools,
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
            if model.provider not in {
                ProviderEnum.ARK,
                ProviderEnum.DEEPSEEK,
                ProviderEnum.MINIMAX,
                ProviderEnum.MOONSHOT,
                ProviderEnum.OPENAI,
                ProviderEnum.QWEN,
                ProviderEnum.ZAI,
            }:
                raise ProviderException(
                    message=(
                        "MCP is currently supported only for Ark, DeepSeek, MiniMax, Moonshot, "
                        "OpenAI, Qwen, and Z.ai Chat"
                    ),
                    code=ErrorCodeEnum.MCP_UNSUPPORTED,
                )
            if self._mcp_tool_orchestration_service is None:
                raise ProviderException(
                    message="MCP service is not configured",
                    code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
                )
            return await self._mcp_tool_orchestration_service.run(
                options=command.mcp,
                messages=initial_messages,
                invoke_model=invoke_model,
                trace_id=command.trace_id,
                request_id=command.request_id,
            )

        return await invoke_model(initial_messages, [])

    async def _record_failed_attempt(
        self,
        exc: NonRetryableProviderException | RetryableProviderException,
        *,
        command: ChatCompletionsCreateCommand,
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
            model_id=command.model_id,
            model=model,
            input_tokens_include_cache=True,
            billing_at_utc=billing_at_utc,
            pricing_context=pricing_context,
        )

    @staticmethod
    def _context_length_overflow(
        exc: BaseException,
        *,
        command: ChatCompletionsCreateCommand,
        model: RegisteredModel,
        pricing_context: TextPricingRequestContext | None,
    ) -> ContextLengthExceededException | None:
        """``CONTEXT_LENGTH_EXCEEDED`` form of a provider failure (``None`` otherwise)."""
        return context_length_exceeded_exception(
            exc,
            model_id=command.model_id,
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
        command: ChatCompletionsCreateCommand,
        model: RegisteredModel,
        request: ChatCompletionsRequest,
    ) -> ChatCompletionsRequest | None:
        """The request for the single retry after an upstream ``max_tokens`` rejection.

        Only a value that was sent can be lowered; the field is optional here.
        """
        retry = model_max_tokens_retry(exc, sent=request.max_tokens, model_id=command.model_id)
        if retry is None:
            return None
        logger.warning(
            "upstream rejected max_tokens, retrying once endpoint=chat_completions provider=%s "
            "model=%s sent_max_tokens=%s retry_max_tokens=%s reason=%s trace_id=%s request_id=%s",
            model.provider.value,
            command.model_id,
            request.max_tokens,
            retry.max_tokens,
            retry.reason.value,
            command.trace_id,
            command.request_id,
        )
        return replace(request, max_tokens=retry.max_tokens)

    async def _invoke_provider(
        self,
        *,
        command: ChatCompletionsCreateCommand,
        model: RegisteredModel,
        keys: list[ProviderCredential],
        adapter: BaseTextAdapter,
        request: ChatCompletionsRequest,
        relay_context: RelayContext,
        billing_at_utc: datetime,
        pricing_context: TextPricingRequestContext | None,
    ) -> ChatCompletionsResult:
        last_retryable_error: RetryableProviderException | None = None
        max_tokens_retried = False
        # At most MAX_KEY_ATTEMPTS_PER_REQUEST keys per model call (retry
        # amplification guard; see app.config.constants). A ``max_tokens``
        # rejection re-queues the same key once (P-040d).
        key_queue = KeyAttemptQueue(limit_key_attempts(keys))
        for credential in key_queue:
            try:
                chat_credential = credential_for_endpoint(credential, ENDPOINT_CHAT_COMPLETIONS)
                logger.info(
                    "provider call start endpoint=chat_completions provider=%s model=%s key_id=%s base_url=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    model.provider_model_name,
                    chat_credential.key_id,
                    chat_credential.base_url,
                    command.trace_id,
                    command.request_id,
                )
                result = await adapter.generate(
                    request=request,
                    relay_context=relay_context,
                    credential=chat_credential,
                )

                await record_text_usage(
                    repository=self._usage_billing_repository,
                    calculator=self._text_pricing_calculator,
                    trace_id=command.trace_id,
                    request_id=command.request_id,
                    provider=result.provider,
                    model_id=command.model_id,
                    model=model,
                    usage=result.usage,
                    input_tokens_include_cache=True,
                    billing_at_utc=billing_at_utc,
                    pricing_context=pricing_context,
                )
                logger.info(
                    "provider call success endpoint=chat_completions provider=%s model=%s key_id=%s base_url=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    model.provider_model_name,
                    chat_credential.key_id,
                    chat_credential.base_url,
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
                    "provider call non-retryable endpoint=chat_completions provider=%s model=%s key_id=%s code=%s trace_id=%s request_id=%s",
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
                        exc, command=command, model=model, request=request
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
                    "provider call retryable endpoint=chat_completions provider=%s model=%s key_id=%s code=%s trace_id=%s request_id=%s",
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
                        exc, command=command, model=model, request=request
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
                    model=command.model_id,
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
