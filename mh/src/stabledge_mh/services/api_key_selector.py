from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import (
    OPENAI_COMPATIBLE_KEY_POOL_PROVIDERS,
    ProviderEnum,
)
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.repo.api_pool_repository import ApiPoolRepository
from stabledge_mh.repo.provider_api_key_repository import ProviderApiKeyRepository
from stabledge_mh.services.provider_endpoint_url_resolver import ProviderEndpoint
from stabledge_mh.services.upstream_quota_key_cooldown import (
    UpstreamQuotaKeyCooldown,
    get_upstream_quota_key_cooldown,
)


class ApiKeySelector:
    def __init__(
        self,
        provider_api_key_repository: ProviderApiKeyRepository,
        *,
        api_pool_repository: ApiPoolRepository | None = None,
        quota_key_cooldown: UpstreamQuotaKeyCooldown | None = None,
    ) -> None:
        """
        :param provider_api_key_repository: repository loading encrypted credentials.
        :param api_pool_repository: optional dedicated-pool repository
            (migration 038). When a request resolves a model bound to an
            ``api_pool_uuid``, the selector draws credentials from the
            pool's ``api_pool_key`` rows instead of ``provider_api_key``.
            ``None`` disables the pool path entirely (legacy-only wiring).
        :param quota_key_cooldown: process-local table of keys whose upstream
            quota is exhausted; cooling keys are moved to the end of the
            candidate list (never removed). ``None`` uses the process-wide
            :func:`get_upstream_quota_key_cooldown` table.
        """
        self._provider_api_key_repository = provider_api_key_repository
        self._api_pool_repository = api_pool_repository
        self._quota_key_cooldown = quota_key_cooldown

    async def select_keys(
        self,
        provider: ProviderEnum,
        endpoint: ProviderEndpoint | None = None,
        runtime: str | None = None,
        api_pool_uuid: str | None = None,
    ) -> list[ProviderCredential]:
        """
        Return all active keys for a provider sorted by ascending priority.

        Migration 023 introduced a nullable ``provider_api_key.runtime``
        column. The selector now branches on the requested ``runtime``:

        * ``runtime is None`` (legacy path) - load only rows whose
          ``runtime IS NULL``. The historical OpenAI-compatible shared
          pool fallback continues to apply here so existing
          deployments that rely on a single ``provider=openai`` key
          pool keep working unchanged.
        * ``runtime`` non-empty (strict path) - load only rows whose
          ``runtime`` equals the requested value. The OpenAI shared
          pool fallback is intentionally **not** triggered: an
          explicit runtime opt-in must not silently spill across
          variant boundaries (vendor official vs reverse
          proxy vs Azure OpenAI).

        Migration 038 adds the dedicated-pool branch: when
        ``api_pool_uuid`` is set the selector returns the pool's active
        ``api_pool_key`` credentials (ordered by priority for failover)
        and never touches ``provider_api_key`` — the per-company access
        check happens upstream in the messages guard.

        :param provider: provider whose credential rows should be loaded.
        :param endpoint: optional logical endpoint used to filter
            endpoint-scoped keys (applied AFTER the runtime branch so
            the row-level ``extra_config.endpoints`` opt-in still
            scopes the runtime-restricted pool).
        :param runtime: optional runtime discriminator; when set,
            switches the selector to the strict catalog-aware path.
        :param api_pool_uuid: optional dedicated pool UUID; when set,
            switches the selector to the pool credential path.
        :return: ordered credentials for iterative retry.
        :raises ProviderException: when no active keys exist.
        """
        pool_uuid_value = (api_pool_uuid or "").strip() or None
        if pool_uuid_value is not None:
            return await self._select_pool_keys(provider, pool_uuid_value, endpoint=endpoint)
        runtime_value = (runtime or "").strip() or None
        keys = await self._provider_api_key_repository.get_active_keys(
            provider,
            runtime=runtime_value,
            runtime_filter=True,
        )
        if (
            runtime_value is None
            and not keys
            and provider in OPENAI_COMPATIBLE_KEY_POOL_PROVIDERS
            and provider != ProviderEnum.OPENAI
        ):
            # Legacy fallback: historically many deployments store a single
            # OpenAI-compatible pool as ``provider=openai`` while the
            # base_url routes to DeepSeek / Qwen / etc. Restricted to
            # ``runtime is None`` because runtime-aware traffic carries an
            # explicit pool selection that MUST NOT spill across variants.
            keys = await self._provider_api_key_repository.get_active_keys(
                ProviderEnum.OPENAI,
                runtime=None,
                runtime_filter=True,
            )
        if endpoint is not None:
            keys = [
                credential
                for credential in keys
                if _credential_supports_endpoint(credential, endpoint)
            ]
        if not keys:
            endpoint_hint = f" endpoint={endpoint}" if endpoint else ""
            runtime_hint = f" runtime={runtime_value}" if runtime_value else ""
            raise ProviderException(
                message=(
                    f"no active api keys for provider: {provider.value}"
                    f"{runtime_hint}{endpoint_hint} "
                    f"(or shared pool 'openai' for OpenAI-compatible vendors)"
                ),
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        return self._deprioritize_cooling(sorted(keys, key=lambda item: item.priority))

    async def _select_pool_keys(
        self,
        provider: ProviderEnum,
        api_pool_uuid: str,
        *,
        endpoint: ProviderEndpoint | None,
    ) -> list[ProviderCredential]:
        """Load active credentials of a dedicated pool, ordered for failover.

        The pool's ``api_pool.provider`` is the source of truth for the
        upstream vendor; we still assert it matches the resolved model's
        ``provider`` so a misconfigured binding fails loudly instead of
        routing a model to the wrong vendor's keys.
        """
        if self._api_pool_repository is None:
            raise ProviderException(
                message=(
                    f"dedicated pool {api_pool_uuid} requested but api pool "
                    "credential lookup is not configured"
                ),
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        credentials = await self._api_pool_repository.select_pool_credentials(api_pool_uuid)
        mismatched = [c for c in credentials if c.provider != provider]
        if mismatched:
            raise ProviderException(
                message=(
                    f"api pool {api_pool_uuid} provider mismatch: model "
                    f"provider={provider.value} but pool key provider="
                    f"{mismatched[0].provider.value}"
                ),
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        if endpoint is not None:
            credentials = [
                credential
                for credential in credentials
                if _credential_supports_endpoint(credential, endpoint)
            ]
        if not credentials:
            endpoint_hint = f" endpoint={endpoint}" if endpoint else ""
            raise ProviderException(
                message=(
                    f"no active api pool keys for pool {api_pool_uuid} "
                    f"(provider={provider.value}){endpoint_hint}"
                ),
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        return self._deprioritize_cooling(sorted(credentials, key=lambda item: item.priority))

    def _deprioritize_cooling(
        self, credentials: list[ProviderCredential]
    ) -> list[ProviderCredential]:
        """Move keys in upstream-quota cooldown to the end (stable, none removed)."""
        cooldown = (
            self._quota_key_cooldown
            if self._quota_key_cooldown is not None
            else get_upstream_quota_key_cooldown()
        )
        return cooldown.deprioritize(credentials)

    async def select_best_key(
        self,
        provider: ProviderEnum,
        endpoint: ProviderEndpoint | None = None,
        runtime: str | None = None,
    ) -> ProviderCredential:
        """
        Return the single highest-priority (lowest numeric priority) credential.

        :param provider: provider whose credentials are queried.
        :param endpoint: optional logical endpoint used to filter endpoint-scoped keys.
        :param runtime: optional runtime discriminator (see :meth:`select_keys`).
        :return: first credential after ``select_keys`` sorting.
        """
        return (await self.select_keys(provider, endpoint=endpoint, runtime=runtime))[0]


def _credential_supports_endpoint(
    credential: ProviderCredential, endpoint: ProviderEndpoint
) -> bool:
    """
    Decide whether a credential row should be used for an endpoint.

    ``extra_config.endpoints`` is intentionally opt-in: rows without it remain
    valid for all endpoints, preserving existing provider key pools.
    """
    extra_config = getattr(credential, "extra_config", None)
    if not isinstance(extra_config, dict):
        return True

    endpoints = extra_config.get("endpoints")
    if endpoints is None:
        endpoint_value = extra_config.get("endpoint")
        if endpoint_value is None:
            return True
        endpoints = [endpoint_value]

    if isinstance(endpoints, str):
        configured = {endpoints.strip()}
    elif isinstance(endpoints, list):
        configured = {str(item).strip() for item in endpoints}
    else:
        return True
    configured.discard("")
    return not configured or endpoint in configured
