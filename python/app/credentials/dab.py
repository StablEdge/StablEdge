"""DAB 请求的统一凭据门禁。

所有访问 desktopAgentBackend 的代码都从这里取 `(api_base, headers)`。全局配置里已经
没有 token 与 DAB 源站可读——它们随每次请求的租约下发。

这样做的关键不只是去重：URL 与 token 来自**同一份租约**，因此不可能出现"新 token
打到旧企业的 URL"或"URL 已更新但 token 还是上一代"的错配——那类错配在旧的异步推送
模型下是可达状态，而它的表现正是一次难以复现的 401。
"""

from __future__ import annotations

from dataclasses import dataclass

from app.config import derive_desktop_agent_api_base

from .lease import DEFAULT_MINIMUM_TTL_SECONDS, CredentialLease, CredentialLeaseError
from .provider import credential_provider


@dataclass(frozen=True, slots=True)
class DabRequestContext:
    """一次 DAB 请求所需的全部凭据语境。"""

    lease: CredentialLease
    api_base: str

    @property
    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.lease.token}"}

    @property
    def generation(self) -> int:
        """本次请求用的凭据代号。首帧前恢复重试要靠它确认拿到了更新的凭据。"""
        return self.lease.generation


def _context(lease: CredentialLease) -> DabRequestContext:
    # Me 的本机租约没有 DAB 地址：推理走进程内组件（`app.llm.core.routing`），不会拼 DAB URL。
    if lease.is_local_core:
        return DabRequestContext(lease=lease, api_base="")
    api_base = derive_desktop_agent_api_base(lease.agent_backend_url)
    if not api_base:
        raise CredentialLeaseError(
            "CREDENTIAL_TEMPORARILY_UNAVAILABLE",
            "credential lease carries no usable desktopAgentBackend address",
            retryable=True,
        )
    return DabRequestContext(lease=lease, api_base=api_base)


async def dab_context(
    *,
    minimum_ttl_seconds: int = DEFAULT_MINIMUM_TTL_SECONDS,
    auth_context_id: str | None = None,
    company_uuid: str | None = None,
    after_generation: int | None = None,
) -> DabRequestContext:
    """取一份可用于 DAB 请求的凭据语境。

    失败时抛 [`CredentialLeaseError`]，**不返回**降级结果。调用方要么带着有效凭据
    发请求，要么明确失败——没有"拿着可能过期的 token 试一下"这个选项。
    """
    lease = await credential_provider().acquire(
        minimum_ttl_seconds=minimum_ttl_seconds,
        auth_context_id=auth_context_id,
        company_uuid=company_uuid,
        after_generation=after_generation,
    )
    return _context(lease)


def dab_context_blocking(*, minimum_ttl_seconds: int = DEFAULT_MINIMUM_TTL_SECONDS) -> DabRequestContext:
    """[`dab_context`] 的同步版本，供无法 await 的调用方使用。

    语义与异步版完全一致（含"失败不降级"），差别只在取租约的方式，见
    [`CredentialProvider.acquire_blocking`]。
    """
    return _context(credential_provider().acquire_blocking(minimum_ttl_seconds=minimum_ttl_seconds))


async def try_dab_context(*, minimum_ttl_seconds: int = DEFAULT_MINIMUM_TTL_SECONDS) -> DabRequestContext | None:
    """给**尽力而为**的旁路用的软失败版本。

    仅适用于"拿不到凭据就跳过本次上报/预取"且不影响用户可见结果的调用点（用量上报、
    模型目录预热等）。用户可见的请求路径必须用 [`dab_context`]，让失败可见。
    """
    try:
        return await dab_context(minimum_ttl_seconds=minimum_ttl_seconds)
    except CredentialLeaseError:
        return None


async def try_remote_dab_context(*, minimum_ttl_seconds: int = DEFAULT_MINIMUM_TTL_SECONDS) -> DabRequestContext | None:
    """只对真实 DAB 有意义的旁路（能力档案、企业提示词模板）用：Me 的本机租约没有 DAB，直接返回 None。"""
    context = await try_dab_context(minimum_ttl_seconds=minimum_ttl_seconds)
    if context is None or context.lease.is_local_core:
        return None
    return context
