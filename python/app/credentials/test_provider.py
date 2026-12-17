"""凭据提供器的行为回归。

锁住的是"根治流式 401"依赖的那几条不变量：缓存命中必须安全、并发只打宿主一次、
失败绝不回退到旧 token、恢复重试必须拿到更新的 generation。
"""

from __future__ import annotations

import asyncio
import contextlib
import json

import httpx
import pytest

from app.credentials.lease import (
    CODE_SESSION_INVALID,
    CODE_TEMPORARILY_UNAVAILABLE,
    CredentialLease,
    CredentialLeaseError,
    now_seconds,
)
from app.credentials.provider import CredentialProvider


def lease_payload(*, generation: int = 1, ttl: int = 3600, company: str = "company-1") -> dict:
    issued = now_seconds()
    return {
        "leaseId": f"lease-{generation}",
        "generation": generation,
        "authContextId": "ctx-1",
        "userUuid": "user-1",
        "companyUuid": company,
        "token": f"token-gen-{generation}",
        "backendUrl": "https://api.example",
        "agentBackendUrl": "https://dab.example",
        "deviceUuid": "device-1",
        "issuedAt": issued,
        "expiresAt": issued + ttl,
    }


class FakeGateway:
    """记录调用次数的假宿主网关。"""

    def __init__(self, responses: list[httpx.Response]) -> None:
        self._responses = list(responses)
        self.calls: list[dict] = []
        self.headers: list[dict] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(json.loads(request.content or b"{}"))
        self.headers.append(dict(request.headers))
        if not self._responses:
            return httpx.Response(503, json={"code": CODE_TEMPORARILY_UNAVAILABLE, "retryable": True})
        return self._responses.pop(0)


@pytest.fixture
def gateway(monkeypatch):
    """把 provider 的 loopback client 换成 mock transport。"""

    def install(responses: list[httpx.Response]) -> FakeGateway:
        fake = FakeGateway(responses)

        @contextlib.asynccontextmanager
        async def client_factory():
            transport = httpx.MockTransport(fake.handler)
            async with httpx.AsyncClient(transport=transport) as client:
                yield client

        monkeypatch.setattr("app.credentials.provider.loopback_client", client_factory)
        monkeypatch.setattr("app.credentials.provider.config.rust_security_url", "http://127.0.0.1:9999")
        monkeypatch.setattr("app.credentials.provider.config.plugin_broker_token", "broker-token")
        return fake

    return install


@pytest.mark.asyncio
async def test_acquires_a_lease_and_authenticates_with_the_broker_token(gateway):
    fake = gateway([httpx.Response(200, json=lease_payload())])
    provider = CredentialProvider()

    lease = await provider.acquire()

    assert lease.token == "token-gen-1"
    assert lease.agent_backend_url == "https://dab.example"
    # 设备标识随租约下发；受保护 Skill 的 X-Device-UUID 只认这份，不再有全局副本。
    assert lease.device_uuid == "device-1"
    assert len(fake.calls) == 1
    # 租约路由必须带 broker token；否则宿主会以 401 拒绝。
    assert fake.headers[0].get("x-stabledge-plugin-token") == "broker-token"


@pytest.mark.asyncio
async def test_cache_hit_avoids_a_second_host_round_trip(gateway):
    fake = gateway([httpx.Response(200, json=lease_payload(ttl=3600))])
    provider = CredentialProvider()

    first = await provider.acquire()
    second = await provider.acquire()

    assert first is second
    assert len(fake.calls) == 1


@pytest.mark.asyncio
async def test_cached_lease_below_required_ttl_is_refetched(gateway):
    # 这正是旧方案会静默放过、然后在流里撞 401 的那一类租约。
    fake = gateway(
        [
            httpx.Response(200, json=lease_payload(generation=1, ttl=30)),
            httpx.Response(200, json=lease_payload(generation=2, ttl=3600)),
        ]
    )
    provider = CredentialProvider()

    await provider.acquire(minimum_ttl_seconds=10)
    renewed = await provider.acquire(minimum_ttl_seconds=120)

    assert renewed.generation == 2
    assert len(fake.calls) == 2


@pytest.mark.asyncio
async def test_concurrent_acquires_hit_the_host_once(gateway):
    fake = gateway([httpx.Response(200, json=lease_payload())])
    provider = CredentialProvider()

    leases = await asyncio.gather(*(provider.acquire() for _ in range(50)))

    assert len({lease.lease_id for lease in leases}) == 1
    assert len(fake.calls) == 1


@pytest.mark.asyncio
async def test_transient_failure_never_falls_back_to_the_cached_token(gateway):
    fake = gateway(
        [
            httpx.Response(200, json=lease_payload(generation=1, ttl=30)),
            httpx.Response(503, json={"code": CODE_TEMPORARILY_UNAVAILABLE, "retryable": True}),
        ]
    )
    provider = CredentialProvider()
    await provider.acquire(minimum_ttl_seconds=10)

    with pytest.raises(CredentialLeaseError) as excinfo:
        await provider.acquire(minimum_ttl_seconds=600)

    assert excinfo.value.retryable is True
    assert not excinfo.value.requires_reauth
    assert len(fake.calls) == 2


@pytest.mark.asyncio
async def test_dead_session_is_reported_as_requiring_reauth(gateway):
    gateway(
        [
            httpx.Response(
                401,
                json={
                    "code": CODE_SESSION_INVALID,
                    "message": "refresh token replayed",
                    "retryable": False,
                    "requiresReauth": True,
                },
            )
        ]
    )
    provider = CredentialProvider()

    with pytest.raises(CredentialLeaseError) as excinfo:
        await provider.acquire()

    assert excinfo.value.code == CODE_SESSION_INVALID
    assert excinfo.value.requires_reauth is True
    assert excinfo.value.retryable is False


@pytest.mark.asyncio
async def test_host_unreachable_is_transient_and_not_a_reauth(gateway, monkeypatch):
    gateway([])
    monkeypatch.setattr("app.credentials.provider.config.rust_security_url", "")
    provider = CredentialProvider()

    with pytest.raises(CredentialLeaseError) as excinfo:
        await provider.acquire()

    assert excinfo.value.retryable is True
    assert not excinfo.value.requires_reauth


@pytest.mark.asyncio
async def test_invalidate_forces_a_fresh_host_round_trip(gateway):
    fake = gateway(
        [
            httpx.Response(200, json=lease_payload(generation=1)),
            httpx.Response(200, json=lease_payload(generation=2)),
        ]
    )
    provider = CredentialProvider()
    await provider.acquire()

    provider.invalidate("DESKTOP_TOKEN_EXPIRED")
    renewed = await provider.acquire()

    assert renewed.generation == 2
    assert len(fake.calls) == 2


@pytest.mark.asyncio
async def test_recovery_requires_a_strictly_newer_generation(gateway):
    # 宿主回了同一代凭据：重试用的还是那份被拒的 token，重放只会重复计费。
    fake = gateway(
        [
            httpx.Response(200, json=lease_payload(generation=7)),
            httpx.Response(200, json=lease_payload(generation=7)),
        ]
    )
    provider = CredentialProvider()
    await provider.acquire()

    with pytest.raises(CredentialLeaseError) as excinfo:
        await provider.acquire(after_generation=7)

    assert excinfo.value.code == CODE_TEMPORARILY_UNAVAILABLE
    assert len(fake.calls) == 2


@pytest.mark.asyncio
async def test_recovery_succeeds_when_the_host_advances_the_generation(gateway):
    gateway(
        [
            httpx.Response(200, json=lease_payload(generation=7)),
            httpx.Response(200, json=lease_payload(generation=8)),
        ]
    )
    provider = CredentialProvider()
    await provider.acquire()

    renewed = await provider.acquire(after_generation=7)

    assert renewed.generation == 8


@pytest.mark.asyncio
async def test_company_scope_mismatch_bypasses_the_cache(gateway):
    # 切企业后旧租约不能被复用，否则长任务会带着旧企业的 token 继续跑。
    fake = gateway(
        [
            httpx.Response(200, json=lease_payload(generation=1, company="company-1")),
            httpx.Response(200, json=lease_payload(generation=2, company="company-2")),
        ]
    )
    provider = CredentialProvider()
    await provider.acquire()

    switched = await provider.acquire(company_uuid="company-2")

    assert switched.company_uuid == "company-2"
    assert fake.calls[1]["company_uuid"] == "company-2"


@pytest.mark.asyncio
async def test_incomplete_lease_is_rejected_rather_than_used(gateway):
    payload = lease_payload()
    payload["token"] = ""
    gateway([httpx.Response(200, json=payload)])
    provider = CredentialProvider()

    with pytest.raises(CredentialLeaseError):
        await provider.acquire()
    assert provider.peek() is None


def test_lease_ttl_helpers_clamp_at_zero():
    lease = CredentialLease.from_payload(lease_payload(ttl=100))
    now = lease.issued_at
    assert lease.remaining_seconds(now) == 100
    assert lease.remaining_seconds(now + 500) == 0
    assert lease.satisfies(100, now)
    assert not lease.satisfies(101, now)


def test_lease_missing_expiry_never_satisfies_a_ttl():
    # 缺 expiresAt 的响应必须被判成"不可用"，而不是"永久有效"。
    lease = CredentialLease.from_payload({"token": "t", "agentBackendUrl": "u"})
    assert lease.expires_at == 0
    assert not lease.satisfies(1)
