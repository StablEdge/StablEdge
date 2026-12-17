"""宿主要求退出后让服务自己退出（Q278-2 / Q-286）：用假 Server。"""

import asyncio
import unittest
from unittest import mock

from app import sidecar_shutdown

# 宿主 src-tauri/src/sidecar/manager.rs 的 SHUTDOWN_EXIT_WAIT_SECS：优雅收尾必须在它之内完成。
HOST_EXIT_WAIT_SECS = 3


class _FakeServer:
    def __init__(self) -> None:
        self.should_exit = False


class SidecarShutdownTests(unittest.IsolatedAsyncioTestCase):
    def tearDown(self) -> None:
        sidecar_shutdown.register(None)

    async def test_exit_is_requested_after_the_current_handler_returns(self) -> None:
        server = _FakeServer()
        sidecar_shutdown.register(server)

        self.assertTrue(sidecar_shutdown.request_exit())
        # 当前请求处理还没让出：响应要先发出去，退出标志随后才置上。
        self.assertFalse(server.should_exit)
        await asyncio.sleep(0)
        self.assertTrue(server.should_exit)

    async def test_without_registered_server_nothing_happens(self) -> None:
        self.assertFalse(sidecar_shutdown.request_exit())

    def test_exit_outside_event_loop_is_immediate(self) -> None:
        server = _FakeServer()
        sidecar_shutdown.register(server)
        self.assertTrue(sidecar_shutdown.request_exit())
        self.assertTrue(server.should_exit)

    def test_cleanup_and_watchdog_fit_inside_host_wait(self) -> None:
        self.assertGreater(sidecar_shutdown.CLEANUP_BUDGET_SECS, 0)
        # Q-286：清理限时做完后看门狗再给一点时间，合计仍在宿主等待之内。
        self.assertLess(
            sidecar_shutdown.CLEANUP_BUDGET_SECS + sidecar_shutdown.EXIT_WATCHDOG_SECS,
            HOST_EXIT_WAIT_SECS,
        )

    async def test_long_wait_returns_early_once_exit_starts(self) -> None:
        sidecar_shutdown.register(_FakeServer())
        released = asyncio.Event()
        waiter = asyncio.create_task(sidecar_shutdown.unless_exiting(released.wait(), lambda: "exiting"))
        await asyncio.sleep(0.01)
        self.assertFalse(waiter.done())
        sidecar_shutdown.request_exit()
        self.assertEqual(await asyncio.wait_for(waiter, 1), "exiting")
        # 退出开始后新来的长等待也不再等。
        late = sidecar_shutdown.unless_exiting(asyncio.sleep(60), lambda: "late")
        self.assertEqual(await asyncio.wait_for(late, 1), "late")

    async def test_long_wait_keeps_its_own_result(self) -> None:
        sidecar_shutdown.register(_FakeServer())

        async def answer() -> str:
            return "polled"

        self.assertEqual(await sidecar_shutdown.unless_exiting(answer(), lambda: "exiting"), "polled")

    async def test_cleanup_is_bounded(self) -> None:
        finished: list[str] = []

        async def slow() -> None:
            await asyncio.sleep(60)
            finished.append("slow")

        async def quick() -> None:
            finished.append("quick")

        with mock.patch.object(sidecar_shutdown, "CLEANUP_BUDGET_SECS", 0.01):
            self.assertFalse(await sidecar_shutdown.run_cleanup(slow()))
            self.assertTrue(await sidecar_shutdown.run_cleanup(quick()))
        self.assertEqual(finished, ["quick"])

    def test_exit_watchdog_only_after_requested_exit(self) -> None:
        sidecar_shutdown.register(_FakeServer())
        with mock.patch.object(sidecar_shutdown.threading, "Timer") as timer:
            self.assertFalse(sidecar_shutdown.arm_exit_watchdog())
            timer.assert_not_called()
            sidecar_shutdown.request_exit()
            self.assertTrue(sidecar_shutdown.arm_exit_watchdog())
        timer.assert_called_once_with(sidecar_shutdown.EXIT_WATCHDOG_SECS, sidecar_shutdown._force_exit)
        self.assertTrue(timer.return_value.daemon)
        timer.return_value.start.assert_called_once_with()

    async def test_lifespan_arms_watchdog_after_cleanup(self) -> None:
        steps: list[str] = []

        async def cleanup() -> None:
            steps.append("cleanup")

        with mock.patch.object(sidecar_shutdown, "arm_exit_watchdog", lambda: steps.append("watchdog")):
            await sidecar_shutdown.finish_lifespan(cleanup())
        self.assertEqual(steps, ["cleanup", "watchdog"])

    def test_force_exit_flushes_then_exits_with_success(self) -> None:
        with mock.patch.object(sidecar_shutdown.os, "_exit") as exit_now:
            sidecar_shutdown._force_exit()
        exit_now.assert_called_once_with(0)


if __name__ == "__main__":
    unittest.main()
