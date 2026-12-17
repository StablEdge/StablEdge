"""mcp_install commit 后的有界等待：等到可用、超时、取消立即返回、等待期间不挡同一事件循环里的其他协程。

全部用假 index 客户端（注入 ``McpGateway(post=...)``）和假时钟 / 假间隔，不真的等。
"""

from __future__ import annotations

import asyncio
import unittest
from typing import Any

from app.mcp.constants import ROUTE_MCP_INDEX
from app.mcp.errors import LOCAL_MCP_SERVER_EXITED, LOCAL_MCP_START_FAILED, LOCAL_MCP_UNTRUSTED
from app.mcp.gateway import McpGateway
from app.mcp.install_constants import (
    INSTALL_HOW_TO_USE_TEMPLATE,
    INSTALL_NOTE_CANCELLED,
    INSTALL_NOTE_FAILED,
    INSTALL_NOTE_NOT_READY,
    INSTALL_NOTE_READY,
    MCP_INSTALL_READY_INDEX_TIMEOUT_SECONDS,
    MCP_INSTALL_READY_MAX_WAIT_SECONDS,
    MCP_INSTALL_READY_POLL_BACKOFF,
    MCP_INSTALL_READY_POLL_INITIAL_SECONDS,
    MCP_INSTALL_READY_POLL_MAX_SECONDS,
    MCP_INSTALL_READY_REASON_MAX_CHARS,
    MCP_SERVER_STATE_BACKOFF,
    MCP_SERVER_STATE_FAULTED,
    MCP_SERVER_STATE_STARTING,
)
from app.mcp.install_ready import (
    ReadyOutcome,
    ReadyState,
    ServerFailure,
    ready_receipt,
    wait_until_ready,
    written_names,
)

THREAD = "t1"
_FS = {"name": "fs", "description": "files"}
_WEB = {"name": "web", "description": "browse"}
#: 守护用的真实超时：取消 / 并发用例里任何一步超过它都算挂住了。
_GUARD_SECONDS = 2.0


def _body(
    *servers: dict[str, Any], version: int = 1, unavailable: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    body: dict[str, Any] = {"servers": list(servers), "catalog_version": version}
    if unavailable is not None:
        body["unavailable"] = unavailable
    return body


def _down(name: str, state: str, code: str = "", message: str = "") -> dict[str, Any]:
    entry: dict[str, Any] = {"name": name, "state": state}
    if code:
        entry.update(error_code=code, message=message)
    return entry


class _Host:
    """按顺序返回 index 响应体（最后一个一直重复）；记下每次的对话 id 与超时。"""

    def __init__(self, *bodies: Any) -> None:
        self.bodies = list(bodies)
        self.calls: list[tuple[str, float]] = []

    async def __call__(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        assert route == ROUTE_MCP_INDEX
        self.calls.append((str(payload.get("thread_id")), timeout))
        return self.bodies[min(len(self.calls), len(self.bodies)) - 1]


class _FakeTime:
    """假时钟 + 假间隔：sleep 只推进时钟、让出一次事件循环。"""

    def __init__(self) -> None:
        self.now = 0.0
        self.slept: list[float] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, delay: float) -> None:
        self.slept.append(delay)
        self.now += delay
        await asyncio.sleep(0)


async def _never(_delay: float = 0.0) -> None:
    await asyncio.Event().wait()


class WaitUntilReadyTests(unittest.IsolatedAsyncioTestCase):
    async def test_ready_once_written_server_appears_and_cache_is_refreshed(self) -> None:
        host = _Host(_body(_WEB), _body(_WEB), _body(_FS, _WEB, version=2))
        gateway = McpGateway(post=host)
        fake = _FakeTime()
        outcome = await wait_until_ready(gateway, THREAD, ["fs"], clock=fake.clock, sleep=fake.sleep)
        self.assertEqual(outcome, ReadyOutcome(ReadyState.READY, ("fs",), ()))
        self.assertEqual(len(host.calls), 3)
        first = MCP_INSTALL_READY_POLL_INITIAL_SECONDS
        self.assertEqual(fake.slept, [first, first * MCP_INSTALL_READY_POLL_BACKOFF])
        self.assertEqual({timeout for _, timeout in host.calls}, {MCP_INSTALL_READY_INDEX_TIMEOUT_SECONDS})
        # 刷新写回了网关缓存：之后的 index()（reminder 走的路径）直接读到新索引，不再打宿主。
        self.assertEqual(await gateway.index(THREAD), [_FS, _WEB])
        self.assertEqual(len(host.calls), 3)

    async def test_timeout_reports_pending_and_stays_within_the_cap(self) -> None:
        host = _Host(_body(_WEB))
        fake = _FakeTime()
        outcome = await wait_until_ready(
            McpGateway(post=host), THREAD, ["fs", "web"], clock=fake.clock, sleep=fake.sleep
        )
        self.assertEqual(outcome, ReadyOutcome(ReadyState.NOT_READY, ("web",), ("fs",)))
        self.assertLessEqual(fake.now, MCP_INSTALL_READY_MAX_WAIT_SECONDS)
        self.assertLessEqual(max(fake.slept), MCP_INSTALL_READY_POLL_MAX_SECONDS)
        self.assertEqual(fake.slept[1], MCP_INSTALL_READY_POLL_INITIAL_SECONDS * MCP_INSTALL_READY_POLL_BACKOFF)
        # 每次轮询后都等一个间隔；等满总时长后不再发请求。
        self.assertEqual(len(host.calls), len(fake.slept))

    async def test_faulted_server_stops_waiting_early_with_the_reason(self) -> None:
        exited = "connection closed: initialize response"
        host = _Host(
            _body(unavailable=[_down("fs", MCP_SERVER_STATE_STARTING)]),
            _body(unavailable=[_down("fs", MCP_SERVER_STATE_BACKOFF, LOCAL_MCP_START_FAILED, exited)]),
            _body(unavailable=[_down("fs", MCP_SERVER_STATE_FAULTED, LOCAL_MCP_START_FAILED, exited)]),
        )
        fake = _FakeTime()
        outcome = await wait_until_ready(McpGateway(post=host), THREAD, ["fs"], clock=fake.clock, sleep=fake.sleep)
        failure = ServerFailure("fs", MCP_SERVER_STATE_FAULTED, LOCAL_MCP_START_FAILED, exited)
        self.assertEqual(outcome, ReadyOutcome(ReadyState.FAILED, (), (), (failure,)))
        # 启动中、退避都继续等，第三次看到故障就停，远不到总时长。
        self.assertEqual(len(host.calls), 3)
        self.assertLess(fake.now, MCP_INSTALL_READY_POLL_MAX_SECONDS * 2)
        receipt = ready_receipt({"status": "ok", "written": ["fs"]}, outcome)
        self.assertIs(receipt["enabled"], False)
        self.assertEqual((receipt["available_now"], receipt["not_enabled_yet"], receipt["how_to_use"]), ([], [], []))
        self.assertEqual(
            receipt["failed_to_start"],
            [{"name": "fs", "state": "faulted", "error_code": LOCAL_MCP_START_FAILED, "reason": exited}],
        )
        self.assertEqual(
            receipt["note"],
            INSTALL_NOTE_FAILED.format(servers="fs", reasons=f"fs (faulted, {LOCAL_MCP_START_FAILED}): {exited}"),
        )

    async def test_intermediate_states_keep_polling_until_ready(self) -> None:
        host = _Host(
            _body(_WEB, unavailable=[_down("fs", MCP_SERVER_STATE_STARTING)]),
            _body(_WEB, unavailable=[_down("fs", MCP_SERVER_STATE_BACKOFF, LOCAL_MCP_SERVER_EXITED, "exited")]),
            _body(_WEB, unavailable=[_down("fs", "idle")]),
            _body(_FS, _WEB),
        )
        fake = _FakeTime()
        outcome = await wait_until_ready(McpGateway(post=host), THREAD, ["fs"], clock=fake.clock, sleep=fake.sleep)
        self.assertEqual(outcome, ReadyOutcome(ReadyState.READY, ("fs",), ()))
        self.assertEqual(len(host.calls), 4)

    async def test_partial_failure_waits_for_the_rest_and_terminal_codes_count(self) -> None:
        untrusted = _down("web", "idle", LOCAL_MCP_UNTRUSTED, "x" * (MCP_INSTALL_READY_REASON_MAX_CHARS * 2))
        host = _Host(
            _body(unavailable=[untrusted, _down("fs", MCP_SERVER_STATE_STARTING)]), _body(_FS, unavailable=[untrusted])
        )
        fake = _FakeTime()
        outcome = await wait_until_ready(
            McpGateway(post=host), THREAD, ["fs", "web"], clock=fake.clock, sleep=fake.sleep
        )
        self.assertIs(outcome.state, ReadyState.FAILED)
        self.assertEqual((outcome.ready, outcome.pending), (("fs",), ()))
        self.assertEqual([(f.name, f.error_code) for f in outcome.failed], [("web", LOCAL_MCP_UNTRUSTED)])
        self.assertEqual(len(outcome.failed[0].message), MCP_INSTALL_READY_REASON_MAX_CHARS)
        self.assertEqual(len(host.calls), 2)

    async def test_failure_of_another_server_is_ignored(self) -> None:
        other = _down("old", MCP_SERVER_STATE_FAULTED, LOCAL_MCP_START_FAILED, "boom")
        host = _Host(_body(unavailable=[other]))
        fake = _FakeTime()
        outcome = await wait_until_ready(McpGateway(post=host), THREAD, ["fs"], clock=fake.clock, sleep=fake.sleep)
        self.assertEqual(outcome, ReadyOutcome(ReadyState.NOT_READY, (), ("fs",)))

    async def test_failed_polls_keep_waiting_and_unavailable_host_skips(self) -> None:
        fake = _FakeTime()

        async def failing(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
            raise RuntimeError("boom")

        outcome = await wait_until_ready(McpGateway(post=failing), THREAD, ["fs"], clock=fake.clock, sleep=fake.sleep)
        self.assertIs(outcome.state, ReadyState.NOT_READY)
        offline = await wait_until_ready(McpGateway(base_url=""), THREAD, ["fs"], sleep=_never)
        self.assertEqual(offline, ReadyOutcome(ReadyState.NOT_READY, (), ("fs",)))

    async def test_cancel_event_returns_immediately_and_stops_polling(self) -> None:
        host = _Host(_body())
        cancel = asyncio.Event()
        task = asyncio.ensure_future(
            wait_until_ready(McpGateway(post=host), THREAD, ["fs"], cancel_event=cancel, sleep=_never)
        )
        while not host.calls:
            await asyncio.sleep(0)
        cancel.set()
        outcome = await asyncio.wait_for(task, _GUARD_SECONDS)
        self.assertEqual(outcome, ReadyOutcome(ReadyState.CANCELLED, (), ("fs",)))
        self.assertEqual(len(host.calls), 1)

    async def test_cancel_event_interrupts_an_in_flight_index_request(self) -> None:
        released: list[bool] = []
        started = asyncio.Event()

        async def hanging(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
            started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                released.append(True)
                raise

        cancel = asyncio.Event()
        task = asyncio.ensure_future(wait_until_ready(McpGateway(post=hanging), THREAD, ["fs"], cancel_event=cancel))
        await asyncio.wait_for(started.wait(), _GUARD_SECONDS)
        cancel.set()
        outcome = await asyncio.wait_for(task, _GUARD_SECONDS)
        self.assertIs(outcome.state, ReadyState.CANCELLED)
        self.assertEqual(released, [True])

    async def test_task_cancellation_propagates_at_once(self) -> None:
        host = _Host(_body())
        task = asyncio.ensure_future(wait_until_ready(McpGateway(post=host), THREAD, ["fs"], sleep=_never))
        while not host.calls:
            await asyncio.sleep(0)
        await asyncio.sleep(0)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await asyncio.wait_for(task, _GUARD_SECONDS)
        self.assertEqual(len(host.calls), 1)

    async def test_waiting_does_not_block_other_coroutines_or_the_gateway(self) -> None:
        gate = asyncio.Event()

        async def post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
            if payload["thread_id"] == THREAD:
                await gate.wait()  # 本对话的轮询一直挂着
                return _body(_FS)
            return _body(_WEB)

        gateway = McpGateway(post=post)
        waiter = asyncio.ensure_future(wait_until_ready(gateway, THREAD, ["fs"]))
        ticks = 0
        for _ in range(5):
            await asyncio.sleep(0)
            ticks += 1
        # 同一网关上别的对话照常取索引，同一事件循环里的协程照常推进。
        other = await asyncio.wait_for(gateway.index("t2"), _GUARD_SECONDS)
        self.assertEqual((ticks, other, waiter.done()), (5, [_WEB], False))
        gate.set()
        outcome = await asyncio.wait_for(waiter, _GUARD_SECONDS)
        self.assertIs(outcome.state, ReadyState.READY)


class ReceiptTests(unittest.TestCase):
    DATA = {"status": "ok", "written": ["fs", "web"], "enabled": False}

    def test_written_names_ignores_junk(self) -> None:
        self.assertEqual(written_names({"written": ["fs", "", 3, "web"]}), ["fs", "web"])
        self.assertEqual(written_names({"written": "fs"}), [])

    def test_ready_receipt(self) -> None:
        receipt = ready_receipt(self.DATA, ReadyOutcome(ReadyState.READY, ("fs", "web"), ()))
        self.assertIs(receipt["enabled"], True)
        self.assertEqual((receipt["available_now"], receipt["not_enabled_yet"]), (["fs", "web"], []))
        self.assertEqual(receipt["note"], INSTALL_NOTE_READY.format(servers="fs, web"))
        self.assertIn("available now", receipt["note"])
        self.assertEqual(receipt["how_to_use"][0], INSTALL_HOW_TO_USE_TEMPLATE.format(name="fs"))

    def test_not_ready_receipt(self) -> None:
        receipt = ready_receipt(self.DATA, ReadyOutcome(ReadyState.NOT_READY, ("web",), ("fs",)))
        self.assertIs(receipt["enabled"], False)
        self.assertEqual((receipt["available_now"], receipt["not_enabled_yet"]), (["web"], ["fs"]))
        self.assertEqual(receipt["note"], INSTALL_NOTE_NOT_READY.format(servers="fs"))
        for phrase in ("not enabled yet", "信任并启用", "this same turn", "Do not end the turn", "server:"):
            self.assertIn(phrase, receipt["note"])
        self.assertEqual(
            receipt["how_to_use"],
            ['tool_search "server:web" → call_deferred_tool', 'tool_search "server:fs" → call_deferred_tool'],
        )

    def test_cancelled_receipt(self) -> None:
        receipt = ready_receipt(self.DATA, ReadyOutcome(ReadyState.CANCELLED, (), ("fs", "web")))
        self.assertIs(receipt["enabled"], False)
        self.assertEqual(receipt["note"], INSTALL_NOTE_CANCELLED.format(servers="fs, web"))
        self.assertIn("call_deferred_tool", receipt["note"])


if __name__ == "__main__":
    unittest.main()
