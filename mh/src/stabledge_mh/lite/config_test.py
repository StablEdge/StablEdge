"""Connection tests ``POST /v1/config/{providers,keys,models}/.../test`` (§3.4, contract v0.2 §5).

One minimal non-streaming ``/v1/messages`` call through the normal service
(same adapters, same trust rule), so a passing test means a real call works:

* provider / key test: exactly one key (provider test: the enabled key with
  the lowest ``priority``; key test: that key, enabled or not);
* model test: keys in the normal order with fail-over ("can this model be
  called now").

A provider / key test that names ``model_id`` writes back to the key and the
provider only when it passes or the upstream rejects the key (401); other
failures may concern that model only and are just returned (Me P-030b).

Me differences to the team contract: the call costs a little and is recorded
in the usage ledger with ``purpose=config_test``; a key not approved for the
origin is never sent (category ``ORIGIN_NOT_TRUSTED``); ``max_tokens`` is 16,
the smallest value every supported upstream accepts.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from time import perf_counter
from typing import Any

from stabledge_mh.application.commands.messages_create_command import MessagesCreateCommand
from stabledge_mh.application.services.messages_application_service import MessagesApplicationService
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.request_principal import RequestPrincipal
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.config_model import LiteConfig, LiteModelEntry, LiteProviderEntry
from stabledge_mh.lite.constants import (
    CONFIG_TEST_MAX_TOKENS,
    CONFIG_TEST_PROMPT,
    CONFIG_TEST_TIMEOUT_SECONDS,
    LOCALE_ZH_CN,
    MODALITY_IMAGE,
    MODALITY_LLM,
    MODALITY_VIDEO,
    MODALITY_VOICE,
    ORIGIN_NOT_TRUSTED,
    USAGE_OUTCOME_ERROR,
    USAGE_PURPOSE_CONFIG_TEST,
)
from stabledge_mh.lite.media_types import media_type_spec
from stabledge_mh.lite.registry import LiteCredentialResolver, runtime_spec_for_type
from stabledge_mh.lite.test_results import TestOutcome, TestResults
from stabledge_mh.lite.upstream_denial import denial_of
from stabledge_mh.lite.usage_context import UsageRequestContext, bind_usage_context, reset_usage_context
from stabledge_mh.lite.usage_store import UsageRow, UsageStore
from stabledge_mh.lite.voice_types import voice_type_spec
from stabledge_mh.services.model_registry_service import RegisteredModel
from stabledge_mh.services.provider_endpoint_url_resolver import ProviderEndpoint

logger = get_logger("model_hub.lite.config_test")

CATEGORY_AUTH_FAILED = ErrorCodeEnum.PROVIDER_AUTH_FAILED.value
CATEGORY_CONNECTION_FAILED = ErrorCodeEnum.PROVIDER_CONNECTION_FAILED.value
CATEGORY_CONNECT_TIMEOUT = ErrorCodeEnum.PROVIDER_CONNECT_TIMEOUT.value
CATEGORY_READ_TIMEOUT = ErrorCodeEnum.PROVIDER_READ_TIMEOUT.value
CATEGORY_MODEL_NOT_AVAILABLE = ErrorCodeEnum.MODEL_NOT_AVAILABLE.value
CATEGORY_MODEL_NOT_CALLABLE = ErrorCodeEnum.MODEL_NOT_CALLABLE.value
CATEGORY_QUOTA_EXHAUSTED = ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED.value
CATEGORY_RATE_LIMITED = ErrorCodeEnum.PROVIDER_RATE_LIMITED.value
CATEGORY_CALL_FAILED = ErrorCodeEnum.PROVIDER_CALL_FAILED.value
CATEGORY_NO_ENABLED_KEY = "NO_ENABLED_KEY"
CATEGORY_NO_MODEL_TO_TEST = "NO_MODEL_TO_TEST"
CATEGORY_ORIGIN_NOT_TRUSTED = ORIGIN_NOT_TRUSTED
# Speech recognition has no cheap probe call yet; the answer is never written back as a status.
CATEGORY_TEST_NOT_SUPPORTED = "TEST_NOT_SUPPORTED"

_CODE_CATEGORY: dict[str, str] = {
    ErrorCodeEnum.PROVIDER_AUTH_FAILED.value: CATEGORY_AUTH_FAILED,
    ErrorCodeEnum.PROVIDER_CONNECTION_FAILED.value: CATEGORY_CONNECTION_FAILED,
    ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED.value: CATEGORY_CONNECTION_FAILED,
    ErrorCodeEnum.PROVIDER_CONNECT_TIMEOUT.value: CATEGORY_CONNECT_TIMEOUT,
    ErrorCodeEnum.PROVIDER_READ_TIMEOUT.value: CATEGORY_READ_TIMEOUT,
    ErrorCodeEnum.PROVIDER_TIMEOUT.value: CATEGORY_READ_TIMEOUT,
    ErrorCodeEnum.MODEL_NOT_AVAILABLE.value: CATEGORY_MODEL_NOT_AVAILABLE,
    ErrorCodeEnum.MODEL_NOT_FOUND.value: CATEGORY_MODEL_NOT_CALLABLE,
    ErrorCodeEnum.MODEL_NOT_CALLABLE.value: CATEGORY_MODEL_NOT_CALLABLE,
    ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED.value: CATEGORY_QUOTA_EXHAUSTED,
    ErrorCodeEnum.PROVIDER_RATE_LIMITED.value: CATEGORY_RATE_LIMITED,
    ErrorCodeEnum.PROVIDER_OVERLOADED.value: CATEGORY_RATE_LIMITED,
    ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE.value: CATEGORY_NO_ENABLED_KEY,
    ORIGIN_NOT_TRUSTED: CATEGORY_ORIGIN_NOT_TRUSTED,
}
# The upstream answered; only the tiny output budget cut the reply short.
_ANSWERED_CODES: frozenset[str] = frozenset({ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE.value})
_STATUS_CATEGORY: dict[int, str] = {
    401: CATEGORY_AUTH_FAILED,
    402: CATEGORY_QUOTA_EXHAUSTED,
    429: CATEGORY_RATE_LIMITED,
}
# Upstream exception types: their MODEL_NOT_FOUND came from the upstream body,
# not from the local catalogue.
_UPSTREAM_EXCEPTIONS: tuple[type[AppBaseException], ...] = (
    ProviderException,
    RetryableProviderException,
    NonRetryableProviderException,
)
# Upstream statuses that are a refusal of access, not a wrong key (that is 401):
# the model is not enabled for this key, or the account / region may not use it.
# They stay PROVIDER_CALL_FAILED with their own wording, whatever code the
# provider table gave them (P-014; no new category).
_ACCESS_DENIED_STATUSES: frozenset[int] = frozenset({403})
# Me P-030b (model page): a test pinned to one model only proves or disproves the
# key itself when it passes or the upstream rejects the key (401). Any other
# failure (403 / 404 / model unavailable / quota / network) may be that model
# only, so it is returned but never written over the key or provider status.
_KEY_LEVEL_FAILURES: frozenset[str] = frozenset({CATEGORY_AUTH_FAILED})
# Refused before anything left the machine: no cost, no usage row.
_LOCAL_CATEGORIES: frozenset[str] = frozenset(
    {
        CATEGORY_NO_ENABLED_KEY,
        CATEGORY_NO_MODEL_TO_TEST,
        CATEGORY_ORIGIN_NOT_TRUSTED,
        CATEGORY_MODEL_NOT_CALLABLE,
        CATEGORY_TEST_NOT_SUPPORTED,
    }
)
# Sanitised texts: never the key, never the upstream body (contract §5).
_MESSAGES: dict[str, tuple[str, str]] = {
    CATEGORY_AUTH_FAILED: ("上游拒绝了这个 Key", "The upstream rejected this key"),
    CATEGORY_CONNECTION_FAILED: ("连不上服务地址", "Could not connect to the service address"),
    CATEGORY_CONNECT_TIMEOUT: ("连接超时", "Connection timed out"),
    CATEGORY_READ_TIMEOUT: ("连上了，但上游没有回应", "Connected, but the upstream did not answer"),
    CATEGORY_MODEL_NOT_AVAILABLE: (
        "上游没有这个模型，或这个 Key 无权使用",
        "The upstream does not offer this model to this key",
    ),
    CATEGORY_MODEL_NOT_CALLABLE: (
        "模型或供应商已停用，或类型不受支持",
        "The model or provider is disabled, or its type is not supported",
    ),
    CATEGORY_QUOTA_EXHAUSTED: ("余额或额度已用尽", "Balance or quota is used up"),
    CATEGORY_RATE_LIMITED: ("被上游限流或上游繁忙", "Rate limited or the upstream is busy"),
    CATEGORY_NO_ENABLED_KEY: (
        "没有可用的 Key（未启用或明文不在）",
        "No usable key (none enabled, or its secret is missing)",
    ),
    CATEGORY_NO_MODEL_TO_TEST: (
        "这个供应商下没有启用的模型，无从测试",
        "The provider has no enabled model to test with",
    ),
    CATEGORY_ORIGIN_NOT_TRUSTED: (
        "这个 Key 还没确认可以发往该地址，未发出请求",
        "This key is not approved for the address yet; nothing was sent",
    ),
    CATEGORY_CALL_FAILED: ("上游返回了错误", "The upstream returned an error"),
    CATEGORY_TEST_NOT_SUPPORTED: (
        "语音识别暂不支持连接测试，提交一次识别任务即可确认；未发出请求",
        "Speech recognition cannot be connection-tested yet; submit one recognition task "
        "to check it. Nothing was sent",
    ),
}

# A bare upstream 404 stays PROVIDER_CALL_FAILED (no new category); it is most
# often a wrong address (a missing or doubled /v1), so it never reads as a
# missing model (P-012).
_STATUS_MESSAGES: dict[int, tuple[str, str]] = {
    404: (
        "上游返回 404，找不到这个地址。请先检查服务地址（比如是否多了或少了 /v1），"
        "地址没问题再核对模型名",
        "The upstream answered 404: the address was not found. Check the service address "
        "first (a missing or doubled /v1), then the model name",
    ),
    403: (
        "上游返回 403，拒绝访问：这个 Key 可能没开通这个模型，或账号没有权限（Key 填错一般是 401）",
        "The upstream answered 403, access denied: this key may not have this model "
        "enabled, or the account lacks permission (a wrong key is usually 401)",
    ),
}

ServiceFactory = Callable[[Any], MessagesApplicationService]


def category_for(exc: BaseException) -> str | None:
    """Contract §5 category of a failed test call; ``None`` when the upstream did answer."""
    denial = denial_of(exc)  # component mode: the host refused to send it
    if denial is not None and denial.code == ORIGIN_NOT_TRUSTED:
        return CATEGORY_ORIGIN_NOT_TRUSTED
    if isinstance(exc, TimeoutError):
        return CATEGORY_CONNECT_TIMEOUT
    if isinstance(exc, AppBaseException):
        code = str(exc.code)
        if code in _ANSWERED_CODES:
            return None
        if code == ErrorCodeEnum.MODEL_NOT_FOUND.value and isinstance(exc, _UPSTREAM_EXCEPTIONS):
            return CATEGORY_MODEL_NOT_AVAILABLE  # the upstream named the model
        if exc.status_code in _ACCESS_DENIED_STATUSES and isinstance(exc, _UPSTREAM_EXCEPTIONS):
            return CATEGORY_CALL_FAILED
        if code in _CODE_CATEGORY:
            return _CODE_CATEGORY[code]
        if exc.status_code in _STATUS_CATEGORY:
            return _STATUS_CATEGORY[exc.status_code]
    return CATEGORY_CALL_FAILED


def _proves_key(report: TestReport) -> bool:
    if report.ok:
        return True
    return report.error is not None and report.error.get("category") in _KEY_LEVEL_FAILURES


def message_for(category: str, locale: str, status_code: int | None = None) -> str:
    texts = _MESSAGES.get(category, _MESSAGES[CATEGORY_CALL_FAILED])
    if category == CATEGORY_CALL_FAILED and status_code in _STATUS_MESSAGES:
        texts = _STATUS_MESSAGES[status_code]
    zh, en = texts
    return zh if locale == LOCALE_ZH_CN else en


@dataclass(frozen=True, slots=True)
class TestTarget:
    """What one test call uses.

    :ivar key_ref: the pinned key (provider / key tests); ``None`` for model
        tests (normal order) and keyless providers.
    :ivar resource: gate name; one test per resource at a time.
    :ivar record_provider / record_key: where the outcome is written back.
    :ivar model_pinned: the caller named the model; then only a pass or a
        key-level failure is written back (:data:`_KEY_LEVEL_FAILURES`).
    """

    __test__ = False  # not a pytest class despite the name

    provider: LiteProviderEntry
    model: LiteModelEntry | None
    key_ref: str | None
    resource: str
    record_provider: bool
    record_key: bool
    precheck_category: str | None = None
    model_pinned: bool = False


@dataclass(frozen=True, slots=True)
class TestReport:
    __test__ = False  # not a pytest class despite the name

    ok: bool
    latency_ms: int
    provider_id: str
    key_ref: str | None
    model_id: str | None
    error: dict[str, Any] | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "latency_ms": self.latency_ms,
            "tested": {
                "provider_id": self.provider_id,
                "key_ref": self.key_ref,
                "model_id": self.model_id,
            },
            "error": self.error,
        }


def _first_enabled_llm_model(config: LiteConfig, provider_id: str) -> LiteModelEntry | None:
    candidates = [
        model
        for model in config.models
        if model.provider == provider_id and model.enabled and model.modality == MODALITY_LLM
    ]
    return min(candidates, key=lambda item: item.model_id) if candidates else None


def _first_enabled_key(provider: LiteProviderEntry) -> str | None:
    enabled = [
        (key.priority, index, key.key_ref) for index, key in enumerate(provider.keys) if key.enabled
    ]
    return min(enabled)[2] if enabled else None


def provider_target(
    config: LiteConfig,
    provider: LiteProviderEntry,
    *,
    model: LiteModelEntry | None,
    key_ref: str | None,
    key_test: bool,
) -> TestTarget:
    """Target of a provider test (``key_test=False``) or a key test (``key_ref`` given).

    ``model`` was validated by the route (exists, belongs to the provider, LLM);
    ``None`` picks the enabled LLM model with the smallest ``model_id``.
    """
    chosen = model or _first_enabled_llm_model(config, provider.id)
    pinned = (
        key_ref
        if key_ref is not None
        else (_first_enabled_key(provider) if provider.needs_key else None)
    )
    precheck: str | None = None
    # Speech, image and video tests would cost money or need real media: never sent.
    testable = voice_type_spec(provider.type) is None and media_type_spec(provider.type) is None
    if not testable:
        precheck = CATEGORY_TEST_NOT_SUPPORTED
    elif chosen is None:
        precheck = CATEGORY_NO_MODEL_TO_TEST
    elif not provider.enabled or not chosen.enabled or runtime_spec_for_type(provider.type) is None:
        precheck = CATEGORY_MODEL_NOT_CALLABLE
    elif provider.needs_key and pinned is None:
        precheck = CATEGORY_NO_ENABLED_KEY
    resource = f"key:{provider.id}:{key_ref}" if key_test else f"provider:{provider.id}"
    return TestTarget(
        provider=provider,
        model=chosen,
        key_ref=pinned,
        resource=resource,
        record_provider=testable and not key_test,
        record_key=testable and pinned is not None,
        precheck_category=precheck,
        model_pinned=model is not None,
    )


_UNTESTED_MODALITIES: frozenset[str] = frozenset({MODALITY_VOICE, MODALITY_IMAGE, MODALITY_VIDEO})


def model_target(config: LiteConfig, model: LiteModelEntry) -> TestTarget | None:
    """Target of a model test; ``None`` when the model's provider entry is gone."""
    provider = config.provider(model.provider)
    if provider is None:
        return None
    precheck: str | None = None
    if model.modality in _UNTESTED_MODALITIES:
        precheck = CATEGORY_TEST_NOT_SUPPORTED
    elif (
        not model.enabled
        or not provider.enabled
        or model.modality != MODALITY_LLM
        or runtime_spec_for_type(provider.type) is None
    ):
        precheck = CATEGORY_MODEL_NOT_CALLABLE
    return TestTarget(
        provider=provider,
        model=model,
        key_ref=None,
        resource=f"model:{model.model_id}",
        record_provider=False,
        record_key=False,
        precheck_category=precheck,
    )


class _PinnedKeyResolver:
    """Hands out exactly one key, so the test says something about that key."""

    def __init__(
        self, base: LiteCredentialResolver, provider: LiteProviderEntry, key_ref: str
    ) -> None:
        self._base = base
        self._provider = provider
        self._key_ref = key_ref

    async def resolve(
        self,
        model: RegisteredModel,
        *,
        company_uuid: str | None,
        endpoint: ProviderEndpoint | None,
        at_utc: datetime | None = None,
    ) -> list[ProviderCredential]:
        return [self._base.pinned_credential(self._provider, self._key_ref, model)]


def _command(
    model: LiteModelEntry, principal: RequestPrincipal, trace_id: str, request_id: str
) -> MessagesCreateCommand:
    options = model.config
    thinking: dict[str, Any] | None = None
    max_tokens: int | None = CONFIG_TEST_MAX_TOKENS
    if options.get("has_thinking") or options.get("thinking_forced"):
        if options.get("supports_thinking_disabled") and not options.get("thinking_forced"):
            thinking = {"type": "disabled"}
        else:
            # A thinking budget must stay below max_tokens: keep the model default.
            max_tokens = None
    return MessagesCreateCommand(
        trace_id=trace_id,
        request_id=request_id,
        model=model.model_id,
        messages=[{"role": "user", "content": CONFIG_TEST_PROMPT}],
        thinking=thinking,
        stream=False,
        max_tokens=max_tokens,
        principal=principal,
    )


class TestInProgressError(Exception):
    """Another test of the same resource is still running."""

    __test__ = False  # not a pytest class despite the name


class ConfigTester:
    def __init__(
        self,
        *,
        resolver: LiteCredentialResolver,
        service_factory: ServiceFactory,
        results: TestResults,
        usage_store: UsageStore,
        usage_log_enabled: Callable[[], bool],
        principal: RequestPrincipal,
        timeout_seconds: float = CONFIG_TEST_TIMEOUT_SECONDS,
    ) -> None:
        self._resolver = resolver
        self._service_factory = service_factory
        self._results = results
        self._usage_store = usage_store
        self._usage_log_enabled = usage_log_enabled
        self._principal = principal
        self._timeout = timeout_seconds

    async def run(
        self,
        target: TestTarget,
        *,
        locale: str,
        trace_id: str | None = None,
        request_id: str | None = None,
    ) -> TestReport:
        """Run one test; outcomes are written back, never raised.

        :raises TestInProgressError: the same resource is being tested right now.
        """
        if not self._results.try_begin(target.resource):
            raise TestInProgressError(target.resource)
        try:
            report = await self._run(
                target,
                locale=locale,
                trace_id=trace_id or uuid.uuid4().hex,
                request_id=request_id or uuid.uuid4().hex,
            )
        finally:
            self._results.end(target.resource)
        self._write_back(target, report)
        return report

    async def _run(
        self, target: TestTarget, *, locale: str, trace_id: str, request_id: str
    ) -> TestReport:
        model_id = target.model.model_id if target.model is not None else None
        if target.precheck_category is not None or target.model is None:
            category = target.precheck_category or CATEGORY_NO_MODEL_TO_TEST
            return self._report(target, model_id, 0, category, locale)
        resolver: Any = self._resolver
        if target.key_ref is not None:
            resolver = _PinnedKeyResolver(self._resolver, target.provider, target.key_ref)
        service = self._service_factory(resolver)
        command = _command(target.model, self._principal, trace_id, request_id)
        context = UsageRequestContext(
            endpoint="messages",
            modality=MODALITY_LLM,
            conversation_id=None,
            purpose=USAGE_PURPOSE_CONFIG_TEST,
        )
        token = bind_usage_context(context)
        started = perf_counter()
        category: str | None = None
        error_code: str | None = None
        status_code: int | None = None
        try:
            await asyncio.wait_for(service.create(command), timeout=self._timeout)
        except Exception as exc:  # noqa: BLE001 - every failure becomes a category
            category = category_for(exc)
            error_code = str(getattr(exc, "code", type(exc).__name__))
            raw_status = getattr(exc, "status_code", None)
            status_code = raw_status if isinstance(raw_status, int) else None
            logger.info(
                "config test failed resource=%s model=%s code=%s status=%s category=%s trace_id=%s",
                target.resource,
                model_id,
                error_code,
                status_code,
                category,
                trace_id,
            )
        finally:
            reset_usage_context(token)
        latency_ms = int((perf_counter() - started) * 1000)
        if category is not None and category not in _LOCAL_CATEGORIES and not context.recorded:
            await self._record_failure(
                target, context, error_code or category, trace_id, request_id
            )
        return self._report(target, model_id, latency_ms, category, locale, status_code)

    def _report(
        self,
        target: TestTarget,
        model_id: str | None,
        latency_ms: int,
        category: str | None,
        locale: str,
        status_code: int | None = None,
    ) -> TestReport:
        error = (
            None
            if category is None
            else {"category": category, "message": message_for(category, locale, status_code)}
        )
        return TestReport(
            ok=category is None,
            latency_ms=latency_ms,
            provider_id=target.provider.id,
            key_ref=target.key_ref,
            model_id=model_id,
            error=error,
        )

    def _write_back(self, target: TestTarget, report: TestReport) -> None:
        if target.model_pinned and not _proves_key(report):
            return
        outcome = TestOutcome(
            ok=report.ok, tested_at=datetime.now(timezone.utc), error=report.error
        )
        if target.record_provider:
            self._results.record_provider(target.provider.id, outcome)
        if target.record_key and target.key_ref is not None:
            self._results.record_key(target.provider.id, target.key_ref, outcome)

    async def _record_failure(
        self,
        target: TestTarget,
        context: UsageRequestContext,
        error_code: str,
        trace_id: str,
        request_id: str,
    ) -> None:
        if not self._usage_log_enabled() or target.model is None:
            return
        try:
            await self._usage_store.insert(
                UsageRow(
                    modality=context.modality,
                    endpoint=context.endpoint,
                    model_id=target.model.model_id,
                    provider_id=target.provider.id,
                    outcome=USAGE_OUTCOME_ERROR,
                    request_id=request_id,
                    trace_id=trace_id,
                    purpose=context.purpose,
                    error_code=error_code,
                    duration_ms=context.elapsed_ms(),
                )
            )
        except Exception:  # noqa: BLE001 - the ledger must never break a test
            logger.exception("config test failure row not written")


__all__ = [
    "CATEGORY_NO_ENABLED_KEY",
    "CATEGORY_NO_MODEL_TO_TEST",
    "ConfigTester",
    "TestInProgressError",
    "TestReport",
    "TestTarget",
    "category_for",
    "message_for",
    "model_target",
    "provider_target",
]
