"""测试用的凭据装配助手。

生产代码里 sidecar 从不自己造租约——它只能向宿主申请。测试不该为此起一个假网关，
所以这里提供一条受控的注入口：直接把一份租约放进进程级 provider 的缓存。

只要注入的 TTL 足够长，`acquire` 就会命中缓存、不发起任何宿主往返，因此被测代码走
的是与生产完全一致的取凭据路径。
"""

from __future__ import annotations

import contextlib
from collections.abc import Iterator

from .lease import CredentialLease, now_seconds
from .provider import credential_provider


def make_lease(
    *,
    agent_backend_url: str,
    token: str = "test-token",
    generation: int = 1,
    ttl_seconds: int = 3600,
    company_uuid: str = "",
    auth_context_id: str = "test-ctx",
    backend_url: str = "https://userbackend.test",
    device_uuid: str = "test-device",
) -> CredentialLease:
    issued = now_seconds()
    return CredentialLease(
        lease_id=f"test-lease-{generation}",
        generation=generation,
        auth_context_id=auth_context_id,
        user_uuid="test-user",
        company_uuid=company_uuid,
        token=token,
        backend_url=backend_url,
        agent_backend_url=agent_backend_url,
        device_uuid=device_uuid,
        issued_at=issued,
        expires_at=issued + ttl_seconds,
    )


@contextlib.contextmanager
def installed_lease(**kwargs: object) -> Iterator[CredentialLease]:
    """在 with 块内让 DAB 调用拿到一份指定的租约，退出时恢复原状。"""
    provider = credential_provider()
    previous = provider.peek()
    previous_password_changed = provider._password_changed_context
    lease = make_lease(**kwargs)  # type: ignore[arg-type]
    provider._lease = lease
    try:
        yield lease
    finally:
        provider._lease = previous
        provider._password_changed_context = previous_password_changed
