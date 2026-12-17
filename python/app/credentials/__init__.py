"""Sidecar 侧凭据域。

访问 DAB 的代码一律经 [`credential_provider`] 取租约，不得自己持有或缓存 token。
设计背景见 [`app.credentials.provider`] 的模块文档。
"""

from .dab import DabRequestContext, dab_context, dab_context_blocking, try_dab_context, try_remote_dab_context
from .lease import (
    CODE_CONTEXT_CHANGED,
    CODE_NOT_AUTHENTICATED,
    CODE_PASSWORD_CHANGE_REQUIRED,
    CODE_SESSION_INVALID,
    CODE_TEMPORARILY_UNAVAILABLE,
    DEFAULT_MINIMUM_TTL_SECONDS,
    CredentialLease,
    CredentialLeaseError,
)
from .provider import CredentialProvider, credential_provider

__all__ = [
    "CODE_CONTEXT_CHANGED",
    "CODE_NOT_AUTHENTICATED",
    "CODE_PASSWORD_CHANGE_REQUIRED",
    "CODE_SESSION_INVALID",
    "CODE_TEMPORARILY_UNAVAILABLE",
    "DEFAULT_MINIMUM_TTL_SECONDS",
    "CredentialLease",
    "CredentialLeaseError",
    "CredentialProvider",
    "DabRequestContext",
    "credential_provider",
    "dab_context",
    "dab_context_blocking",
    "try_dab_context",
    "try_remote_dab_context",
]
