"""关连接时对端已断开（WinError 10054）只记 DEBUG，其余循环异常照旧上报。"""

import asyncio
import logging
import unittest

from app import sidecar_loop_noise


class _ConnectionLostHandle:
    def __repr__(self) -> str:
        return "<Handle _ProactorBasePipeTransport._call_connection_lost(None)>"


def _reset_context() -> dict:
    return {
        "message": "Exception in callback _ProactorBasePipeTransport._call_connection_lost(None)",
        "exception": ConnectionResetError(10054, "remote host closed"),
        "handle": _ConnectionLostHandle(),
    }


class PeerResetFilterTest(unittest.TestCase):
    def setUp(self) -> None:
        self.loop = asyncio.new_event_loop()
        self.seen: list[dict] = []
        self.loop.set_exception_handler(lambda _loop, ctx: self.seen.append(ctx))
        sidecar_loop_noise.install_peer_reset_filter(self.loop)

    def tearDown(self) -> None:
        self.loop.close()

    def test_peer_reset_on_close_is_downgraded_to_debug(self) -> None:
        with self.assertLogs(sidecar_loop_noise.__name__, level=logging.DEBUG) as logs:
            self.loop.call_exception_handler(_reset_context())
        self.assertEqual(self.seen, [])
        self.assertTrue(all(record.levelno == logging.DEBUG for record in logs.records))

    def test_reset_elsewhere_still_reaches_previous_handler(self) -> None:
        context = {"message": "Task exception was never retrieved", "exception": ConnectionResetError()}
        self.loop.call_exception_handler(context)
        self.assertEqual(self.seen, [context])

    def test_other_error_in_connection_lost_still_reaches_previous_handler(self) -> None:
        context = {**_reset_context(), "exception": RuntimeError("boom")}
        self.loop.call_exception_handler(context)
        self.assertEqual(self.seen, [context])

    def test_falls_back_to_default_handler_without_previous(self) -> None:
        loop = asyncio.new_event_loop()
        try:
            sidecar_loop_noise.install_peer_reset_filter(loop)
            with self.assertLogs("asyncio", level=logging.ERROR):
                loop.call_exception_handler({"message": "other failure", "exception": RuntimeError("boom")})
        finally:
            loop.close()


if __name__ == "__main__":
    unittest.main()
