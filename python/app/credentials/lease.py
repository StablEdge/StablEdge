"""凭据租约的值类型与失败分类（Rust `src-tauri/src/credentials/lease.rs` 的镜像）。"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any, Final

#: 一次 DAB 建流 + 首帧的合理上界。与 Rust 侧 `DEFAULT_MINIMUM_TTL_SECS` 保持一致。
DEFAULT_MINIMUM_TTL_SECONDS: Final = 120

#: 宿主签发失败的稳定 code。与 Rust `LeaseError::code` 同源。
CODE_NOT_AUTHENTICATED: Final = "CREDENTIAL_NOT_AUTHENTICATED"
CODE_CONTEXT_CHANGED: Final = "CREDENTIAL_CONTEXT_CHANGED"
CODE_SESSION_INVALID: Final = "CREDENTIAL_SESSION_INVALID"
CODE_TEMPORARILY_UNAVAILABLE: Final = "CREDENTIAL_TEMPORARILY_UNAVAILABLE"
CODE_UNAUTHORIZED: Final = "CREDENTIAL_LEASE_UNAUTHORIZED"
#: Q-91 强制改密期间宿主拒签 Effective 租约（会话仍有效：不重试、不要求重新登录），原样透传。
CODE_PASSWORD_CHANGE_REQUIRED: Final = "CREDENTIAL_PASSWORD_CHANGE_REQUIRED"
#: 本地模型核心租约（StablEdge Me）的登录上下文。组件化以后（对齐稿 v0.1 §9.2）核心在 sidecar 进程里，
#: 这类租约由 sidecar 自己给出（:func:`local_core_lease`），不带地址和令牌，只用来把推理路由到组件。
ME_LOCAL_AUTH_CONTEXT: Final = "me-local"
#: 本机租约不会过期：给一个远大于任何最小 TTL 的有效期。
_LOCAL_LEASE_TTL_SECONDS: Final = 10 * 365 * 24 * 3600


def now_seconds() -> int:
    return int(time.time())


@dataclass(frozen=True, slots=True)
class CredentialLease:
    """一次 DAB 请求的凭据租约。

    把 token 与"它属于哪个登录上下文、哪个企业、哪一代凭据、什么时候失效"绑成一个
    不可分割的值。消费方不再需要从别处拼 `backend_url` 或企业身份——那正是旧推送
    通道产生错配的地方。
    """

    lease_id: str
    generation: int
    auth_context_id: str
    user_uuid: str
    company_uuid: str
    token: str
    backend_url: str
    agent_backend_url: str
    device_uuid: str
    issued_at: int
    expires_at: int

    @property
    def is_local_core(self) -> bool:
        """租约指向本地模型核心（而不是 DAB）。"""
        return self.auth_context_id == ME_LOCAL_AUTH_CONTEXT

    def remaining_seconds(self, now: int | None = None) -> int:
        """剩余有效秒数，已过期时为 0。"""
        return max(0, self.expires_at - (now if now is not None else now_seconds()))

    def satisfies(self, minimum_ttl_seconds: int, now: int | None = None) -> bool:
        """是否满足调用方要求的最小 TTL。

        与宿主侧用的是同一个谓词，避免"宿主认为够新、sidecar 认为已过期"的分歧。
        """
        return self.remaining_seconds(now) >= minimum_ttl_seconds

    @classmethod
    def from_payload(cls, payload: dict[str, Any]) -> CredentialLease:
        """解析宿主响应。

        缺字段一律按"不可用"处理：`expires_at` 缺失会得到 0，任何 TTL 判定都失败，
        从而触发重新申请，而不是让一份来历不明的 token 进入 DAB 请求。
        """

        def text(key: str) -> str:
            value = payload.get(key)
            return value if isinstance(value, str) else ""

        def number(key: str) -> int:
            value = payload.get(key)
            return int(value) if isinstance(value, int | float) and not isinstance(value, bool) else 0

        return cls(
            lease_id=text("leaseId"),
            generation=number("generation"),
            auth_context_id=text("authContextId"),
            user_uuid=text("userUuid"),
            company_uuid=text("companyUuid"),
            token=text("token"),
            backend_url=text("backendUrl"),
            agent_backend_url=text("agentBackendUrl"),
            device_uuid=text("deviceUuid"),
            issued_at=number("issuedAt"),
            expires_at=number("expiresAt"),
        )


def local_core_lease(now: int | None = None) -> CredentialLease:
    """Me 的本机租约：没有登录、企业、令牌和后端地址，推理走进程内组件。"""
    issued_at = now if now is not None else now_seconds()
    return CredentialLease(
        lease_id=ME_LOCAL_AUTH_CONTEXT,
        generation=1,
        auth_context_id=ME_LOCAL_AUTH_CONTEXT,
        user_uuid="",
        company_uuid="",
        token="",
        backend_url="",
        agent_backend_url="",
        device_uuid="",
        issued_at=issued_at,
        expires_at=issued_at + _LOCAL_LEASE_TTL_SECONDS,
    )


class CredentialLeaseError(RuntimeError):
    """宿主拒绝签发凭据租约。

    `retryable` / `requires_reauth` 直接来自宿主的分类，**不**在 sidecar 侧凭状态码
    或文本重新猜测：猜错的两个方向都很糟——把临时故障当会话失效会把用户无谓踢回
    登录页，反过来会让已死的会话陷入无意义的重试循环。
    """

    def __init__(
        self,
        code: str,
        message: str,
        *,
        retryable: bool = False,
        requires_reauth: bool = False,
        status: int | None = None,
    ) -> None:
        super().__init__(message or code)
        self.code = code
        self.retryable = retryable
        self.requires_reauth = requires_reauth
        self.status = status

    @classmethod
    def from_payload(cls, status: int, payload: Any) -> CredentialLeaseError:
        if isinstance(payload, dict):
            code = payload.get("code")
            if isinstance(code, str) and code:
                return cls(
                    code,
                    str(payload.get("message") or code),
                    retryable=payload.get("retryable") is True,
                    requires_reauth=payload.get("requiresReauth") is True,
                    status=status,
                )
        # 宿主没给结构化 body（进程刚起、网关 5xx）：按临时故障处理，可重试但不
        # 要求重新登录。
        return cls(
            CODE_TEMPORARILY_UNAVAILABLE,
            f"credential lease request failed with HTTP {status}",
            retryable=True,
            status=status,
        )
