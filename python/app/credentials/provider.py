"""Sidecar 侧统一凭据提供器。

# 为什么所有 DAB 调用都必须经过它

旧路径是宿主把 token 异步推给 sidecar（`POST /credentials`），sidecar 存进进程级
配置长期持有。这份副本没有有效期概念，也不知道宿主是否已经换过 token，于是"流到
一半偶发 401"成了无法通过调参消除的窗口。该推送通道与其配置字段现已删除。

本模块把凭据改成**每次用前申请的租约**：

- 唯一来源是宿主的 `/secure/agent/credential-lease`，sidecar 不再持久化 token；
- 内存里只缓存当前租约，且缓存命中的判据是"剩余 TTL 仍满足调用方要求"——由租约
  自带的 `expires_at` 决定，因此命中即安全；
- 申请失败**绝不**回退返回旧租约。宁可让本次请求以结构化错误失败，也不能拿一份
  可能已过期的 token 去建流。

StablEdge Me 没有 DAB 也没有登录：不向宿主申请，直接给本机租约（`lease.local_core_lease`），
推理按它路由到 sidecar 里的 MH 组件（`app.llm.core.routing`）。
"""

from __future__ import annotations

import asyncio
import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import httpx

from app.config import config
from app.flavor import is_me_build
from app.plugins.constants import PLUGIN_BROKER_HEADER
from app.security_proxy.compat import loopback_client
from app.security_proxy.routes import _ROUTE_CREDENTIAL_LEASE

from .lease import (
    CODE_TEMPORARILY_UNAVAILABLE,
    DEFAULT_MINIMUM_TTL_SECONDS,
    CredentialLease,
    CredentialLeaseError,
    local_core_lease,
    now_seconds,
)
from .password_change_required import PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE, is_password_change_required_http_response
from .password_changed import (
    PASSWORD_CHANGED_TOOL_MESSAGE,
    is_password_changed_http_response,
    password_changed_error,
)

logger = logging.getLogger(__name__)

#: 申请租约的超时。必须有界——它挂在发流的关键路径上，宁可以可重试错误失败，也不
#: 能让一条流无限等下去。宿主自身的 userbackend 调用超时是 15s，这里留出余量。
_LEASE_REQUEST_TIMEOUT_SECONDS = 20.0


class CredentialProvider:
    """当前进程唯一的凭据租约持有者。

    并发安全：申请走一把 `asyncio.Lock`，因此 N 个并发 DAB 请求最多触发一次宿主
    往返；宿主侧自己还有一层 single-flight 保护真正的 token 轮转。
    """

    def __init__(self) -> None:
        self._lease: CredentialLease | None = None
        self._lock = asyncio.Lock()
        #: DAB 已声明「密码已修改」的登录上下文（0077）。宿主未必已知情，仍可能签发同一上下文的
        #: 租约；这里拒收，免得每轮都先撞一次 DAB 401。换了上下文（重新登录）即解除。
        self._password_changed_context: str | None = None

    def peek(self) -> CredentialLease | None:
        """返回当前缓存的租约，不触发任何申请。仅用于日志与诊断。"""
        return self._lease

    def invalidate(self, reason: str = "") -> None:
        """丢弃缓存租约，强制下一次 `acquire` 走宿主。

        用于 DAB 明确回报 `DESKTOP_TOKEN_EXPIRED` 之后：此时本地租约看起来可能还
        "没到期"（时钟偏移、服务端提前失效），只有强制回源才能拿到更高 generation。
        """
        if self._lease is not None:
            logger.info("discarding credential lease (%s)", reason or "invalidated")
        self._lease = None

    def mark_password_changed(self, auth_context_id: str) -> None:
        """DAB 回报「密码已修改」：丢掉缓存租约，并拒收该上下文之后的租约。"""
        logger.warning("credential context revoked by password change ctx=%s", auth_context_id[:8] or "-")
        self._password_changed_context = auth_context_id or None
        self._lease = None

    def _accept(self, lease: CredentialLease) -> CredentialLease:
        """宿主新签的租约：仍属已标记的上下文则拒收，否则解除标记并缓存。"""
        if self._password_changed_context and lease.auth_context_id == self._password_changed_context:
            raise password_changed_error()
        self._password_changed_context = None
        self._lease = lease
        return lease

    def mark_if_password_changed(self, response: httpx.Response, auth_context_id: str) -> bool:
        """工具直连 DAB 的响应是 401 + ``PASSWORD_CHANGED`` 时标记并返回 ``True``。"""
        if not is_password_changed_http_response(response):
            return False
        self.mark_password_changed(auth_context_id)
        return True

    def raise_for_dab_status(self, response: httpx.Response, auth_context_id: str) -> None:
        """工具直连 DAB 的 ``raise_for_status``：改密 401 先标记，再以 ``PASSWORD_CHANGED_TOOL_MESSAGE`` 抛出。

        403 + 4223（Q-91 强制改密）以 ``PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE`` 抛出：会话仍有效，不标记、不丢租约。
        """
        if self.mark_if_password_changed(response, auth_context_id):
            raise httpx.HTTPStatusError(PASSWORD_CHANGED_TOOL_MESSAGE, request=response.request, response=response)
        if is_password_change_required_http_response(response):
            message = PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE
            raise httpx.HTTPStatusError(message, request=response.request, response=response)
        response.raise_for_status()

    async def acquire(
        self,
        *,
        minimum_ttl_seconds: int = DEFAULT_MINIMUM_TTL_SECONDS,
        auth_context_id: str | None = None,
        company_uuid: str | None = None,
        after_generation: int | None = None,
    ) -> CredentialLease:
        """取一份满足 `minimum_ttl_seconds` 的租约。

        `after_generation` 用于首帧前的单次恢复：要求拿到的租约**严格新于**失败时
        用的那一代。拿不到更新的凭据就说明重试也是同一份 token，此时抛错而不是白
        白重放一次请求（那会重复计费）。
        """
        cached = self._usable_cached(minimum_ttl_seconds, auth_context_id, company_uuid, after_generation)
        if cached is not None:
            return cached

        async with self._lock:
            # 二次确认：排在锁上等待期间，先到的请求很可能已经拿到新租约了。
            cached = self._usable_cached(minimum_ttl_seconds, auth_context_id, company_uuid, after_generation)
            if cached is not None:
                return cached

            lease = await self._request_lease(minimum_ttl_seconds, auth_context_id, company_uuid)
            if after_generation is not None and lease.generation <= after_generation:
                # 宿主给回了同一代凭据：重试用的还是那份被拒的 token，没有意义。
                raise CredentialLeaseError(
                    CODE_TEMPORARILY_UNAVAILABLE,
                    "host returned the same credential generation; nothing newer to retry with",
                    retryable=True,
                )
            return self._accept(lease)

    def acquire_blocking(
        self,
        *,
        minimum_ttl_seconds: int = DEFAULT_MINIMUM_TTL_SECONDS,
    ) -> CredentialLease:
        """同步调用方的取租约入口（LangChain 的 sync bridge 等）。

        绝大多数情况下命中缓存直接返回。确实需要回源时，在**独立线程的独立事件循环**
        里发一次请求：同步入口可能正跑在某个事件循环所在的线程上，直接 `asyncio.run`
        会抛 `RuntimeError`。

        这条路径不走 `self._lock`——`asyncio.Lock` 绑定在首次使用的事件循环上，跨循环
        复用是非法的。省掉锁只会在极端并发下多打宿主一次，而宿主自己是 single-flight
        的，因此不影响正确性。
        """
        cached = self._usable_cached(minimum_ttl_seconds, None, None, None)
        if cached is not None:
            return cached

        with ThreadPoolExecutor(max_workers=1, thread_name_prefix="cred-lease") as pool:
            lease = pool.submit(lambda: asyncio.run(self._request_lease(minimum_ttl_seconds, None, None))).result()
        return self._accept(lease)

    def _usable_cached(
        self,
        minimum_ttl_seconds: int,
        auth_context_id: str | None,
        company_uuid: str | None,
        after_generation: int | None,
    ) -> CredentialLease | None:
        lease = self._lease
        if lease is None:
            return None
        if not lease.satisfies(minimum_ttl_seconds):
            return None
        if auth_context_id and lease.auth_context_id != auth_context_id:
            return None
        if company_uuid is not None and lease.company_uuid != company_uuid:
            return None
        if after_generation is not None and lease.generation <= after_generation:
            return None
        return lease

    async def _request_lease(
        self,
        minimum_ttl_seconds: int,
        auth_context_id: str | None,
        company_uuid: str | None,
    ) -> CredentialLease:
        if is_me_build():
            return local_core_lease()
        base_url = (config.rust_security_url or "").rstrip("/")
        if not base_url:
            raise CredentialLeaseError(
                CODE_TEMPORARILY_UNAVAILABLE,
                "Security Gateway address is not configured yet",
                retryable=True,
            )
        payload: dict[str, Any] = {"minimum_ttl_seconds": minimum_ttl_seconds}
        if auth_context_id:
            payload["auth_context_id"] = auth_context_id
        if company_uuid is not None:
            payload["company_uuid"] = company_uuid

        try:
            async with loopback_client() as client:
                response = await client.post(
                    f"{base_url}{_ROUTE_CREDENTIAL_LEASE}",
                    json=payload,
                    headers={PLUGIN_BROKER_HEADER: config.plugin_broker_token},
                    timeout=_LEASE_REQUEST_TIMEOUT_SECONDS,
                )
        except Exception as exc:
            # 宿主不可达（重启中、端口未就绪）是临时状况；这里**不**回退到缓存租约，
            # 因为无法确认它是否仍有效。
            raise CredentialLeaseError(
                CODE_TEMPORARILY_UNAVAILABLE,
                f"credential lease request failed: {exc}",
                retryable=True,
            ) from exc

        if response.is_error:
            body: Any = None
            try:
                body = response.json()
            except Exception:
                body = None
            error = CredentialLeaseError.from_payload(response.status_code, body)
            logger.warning(
                "credential lease denied code=%s retryable=%s reauth=%s",
                error.code,
                error.retryable,
                error.requires_reauth,
            )
            raise error

        lease = CredentialLease.from_payload(response.json())
        if not lease.token or not lease.agent_backend_url:
            raise CredentialLeaseError(
                CODE_TEMPORARILY_UNAVAILABLE,
                "host returned an incomplete credential lease",
                retryable=True,
            )
        logger.info(
            "credential lease acquired gen=%s ttl=%ss company=%s",
            lease.generation,
            lease.remaining_seconds(now_seconds()),
            lease.company_uuid[:8] or "-",
        )
        return lease


#: 进程级单例。凭据是进程级资源，多个实例会各自缓存一份租约，重新引入不同步。
_provider = CredentialProvider()


def credential_provider() -> CredentialProvider:
    return _provider
