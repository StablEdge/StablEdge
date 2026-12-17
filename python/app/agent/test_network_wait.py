"""断网轮询单测：离线判定、轮询恢复后原样重发（不计重试）、取消、超时与在线探测。"""

from __future__ import annotations

import asyncio
import errno
import socket
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from app.agent import llm_retry, network_wait
from app.agent.llm_retry import ainvoke_with_retry
from app.agent.model_failover import classify_failover_reason
from app.agent.model_failover_constants import (
    CUSTOM_EVENT_NETWORK_RESTORED,
    CUSTOM_EVENT_NETWORK_WAIT,
    NETWORK_OFFLINE_ATTR,
    NETWORK_POLL_INTERVAL_SECONDS,
)
from app.agent.network_wait import is_network_transport_error, probe_online, wait_for_network


def _probe(results: list[bool]):
    async def probe() -> bool:
        return results.pop(0) if results else True

    return probe


class TransportErrorTests(unittest.TestCase):
    def test_connect_dns_unreachable_are_network_errors(self) -> None:
        self.assertTrue(is_network_transport_error(httpx.ConnectError("refused")))
        self.assertTrue(is_network_transport_error(httpx.ConnectTimeout("timeout")))
        self.assertTrue(is_network_transport_error(socket.gaierror("dns")))
        self.assertTrue(is_network_transport_error(OSError(errno.ENETUNREACH, "unreachable")))

    def test_wrapped_chain_is_followed(self) -> None:
        try:
            try:
                raise httpx.ConnectError("refused")
            except httpx.ConnectError as inner:
                raise RuntimeError("wrapped") from inner
        except RuntimeError as outer:
            self.assertTrue(is_network_transport_error(outer))

    def test_read_timeout_and_upstream_errors_are_not_network_errors(self) -> None:
        self.assertFalse(is_network_transport_error(httpx.ReadTimeout("slow")))
        self.assertFalse(is_network_transport_error(httpx.RemoteProtocolError("closed")))
        self.assertFalse(is_network_transport_error(RuntimeError("Backend LLM HTTP 502")))


class WaitForNetworkTests(unittest.IsolatedAsyncioTestCase):
    async def test_online_probe_returns_false_without_events(self) -> None:
        emit = AsyncMock()
        with patch.object(network_wait, "emit_custom_event", emit):
            resumed = await wait_for_network(httpx.ConnectError("x"), source="agent", probe=_probe([True]))
        self.assertFalse(resumed)
        emit.assert_not_awaited()

    async def test_offline_then_restored_emits_wait_and_restored(self) -> None:
        emit = AsyncMock()
        sleep = AsyncMock()
        with patch.object(network_wait, "emit_custom_event", emit), patch.object(network_wait.asyncio, "sleep", sleep):
            resumed = await wait_for_network(
                httpx.ConnectError("x"), source="agent", probe=_probe([False, False, True])
            )
        self.assertTrue(resumed)
        names = [c.args[0] for c in emit.await_args_list]
        self.assertEqual(names, [CUSTOM_EVENT_NETWORK_WAIT, CUSTOM_EVENT_NETWORK_RESTORED])
        wait_payload = emit.await_args_list[0].args[1]
        self.assertEqual(wait_payload["poll_interval"], NETWORK_POLL_INTERVAL_SECONDS)
        self.assertIn("started_at", wait_payload)
        self.assertEqual(sleep.await_count, 2)
        sleep.assert_awaited_with(NETWORK_POLL_INTERVAL_SECONDS)

    async def test_timeout_raises_original_error_marked_offline(self) -> None:
        exc = httpx.ConnectError("offline")
        with patch.object(network_wait, "emit_custom_event", AsyncMock()):
            with self.assertRaises(httpx.ConnectError) as ctx:
                await wait_for_network(
                    exc, source="agent", probe=AsyncMock(return_value=False), poll_interval=0, max_wait=0.05
                )
        self.assertIs(ctx.exception, exc)
        self.assertTrue(getattr(ctx.exception, NETWORK_OFFLINE_ATTR))
        self.assertIsNone(classify_failover_reason(ctx.exception))

    async def test_polling_is_cancellable(self) -> None:
        with patch.object(network_wait, "emit_custom_event", AsyncMock()):
            task = asyncio.create_task(
                wait_for_network(
                    httpx.ConnectError("x"), source="agent", probe=_probe([False] * 1000), poll_interval=10
                )
            )
            await asyncio.sleep(0.01)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task


class RetryIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_offline_failure_resends_without_consuming_retries(self) -> None:
        attempts = {"n": 0}

        async def invoke() -> str:
            attempts["n"] += 1
            if attempts["n"] == 1:
                raise httpx.ConnectError("offline")
            return "ok"

        retry_emit = AsyncMock()
        with (
            patch.object(llm_retry, "wait_for_network", AsyncMock(return_value=True)) as waiter,
            patch.object(llm_retry, "_emit_retry_event", retry_emit),
        ):
            result = await ainvoke_with_retry(invoke, source="agent", backoff=(), network_wait=True)
        self.assertEqual(result, "ok")
        self.assertEqual(attempts["n"], 2)
        waiter.assert_awaited_once()
        retry_emit.assert_not_awaited()

    async def test_online_transport_error_uses_normal_retry(self) -> None:
        attempts = {"n": 0}

        async def invoke() -> str:
            attempts["n"] += 1
            if attempts["n"] == 1:
                raise httpx.ConnectError("upstream refused")
            return "ok"

        with (
            patch.object(llm_retry, "wait_for_network", AsyncMock(return_value=False)),
            patch.object(llm_retry, "_emit_retry_event", AsyncMock()) as retry_emit,
            patch.object(llm_retry.asyncio, "sleep", AsyncMock()),
        ):
            result = await ainvoke_with_retry(invoke, source="agent", backoff=(0.0,), network_wait=True)
        self.assertEqual(result, "ok")
        retry_emit.assert_awaited_once()

    async def test_network_wait_disabled_by_default(self) -> None:
        async def invoke() -> str:
            raise httpx.ConnectError("offline")

        with patch.object(llm_retry, "wait_for_network", AsyncMock()) as waiter:
            with self.assertRaises(httpx.ConnectError):
                await ainvoke_with_retry(invoke, source="agent", backoff=())
        waiter.assert_not_awaited()


class ProbeOnlineTests(unittest.IsolatedAsyncioTestCase):
    async def test_no_target_counts_as_online(self) -> None:
        with patch.object(network_wait, "_probe_target", AsyncMock(return_value=None)):
            self.assertTrue(await probe_online())

    async def test_connection_failure_is_offline(self) -> None:
        with (
            patch.object(network_wait, "_probe_target", AsyncMock(return_value=("dab.invalid", 443))),
            patch.object(network_wait.asyncio, "open_connection", AsyncMock(side_effect=OSError("down"))),
        ):
            self.assertFalse(await probe_online())

    async def test_successful_handshake_is_online(self) -> None:
        writer = unittest.mock.MagicMock()
        writer.wait_closed = AsyncMock()
        with (
            patch.object(network_wait, "_probe_target", AsyncMock(return_value=("dab.example", 443))),
            patch.object(network_wait.asyncio, "open_connection", AsyncMock(return_value=(object(), writer))),
        ):
            self.assertTrue(await probe_online())
        writer.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
