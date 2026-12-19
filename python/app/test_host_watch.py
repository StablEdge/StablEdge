import os
import subprocess
import sys
import threading
import unittest
from unittest import mock

from app import host_watch


def _dead_pid() -> int:
    proc = subprocess.Popen([sys.executable, "-c", "pass"])
    proc.wait()
    return proc.pid


@unittest.skipIf(sys.platform == "win32", "Windows 由 Job Object 纳管")
class HostWatchTest(unittest.TestCase):
    def test_alive_host_and_same_parent_is_not_gone(self) -> None:
        self.assertIsNone(host_watch.host_gone_reason(os.getppid(), os.getppid()))

    def test_parent_change_is_detected(self) -> None:
        self.assertEqual(
            host_watch.host_gone_reason(os.getppid() + 1, None),
            "parent process changed",
        )

    def test_dead_host_pid_is_detected(self) -> None:
        self.assertEqual(
            host_watch.host_gone_reason(os.getppid(), _dead_pid()),
            "host process exited",
        )

    def test_invalid_host_pid_env_is_ignored(self) -> None:
        for raw in (None, "", "abc", "-5", "0", "1"):
            self.assertIsNone(host_watch._parse_host_pid(raw), raw)
        self.assertEqual(host_watch._parse_host_pid("4321"), 4321)

    def test_watch_terminates_when_host_exits(self) -> None:
        fired = threading.Event()
        env = {host_watch.HOST_PID_ENV: str(_dead_pid())}
        with mock.patch.dict(os.environ, env), mock.patch.object(host_watch, "POLL_SECONDS", 0.01):
            thread = host_watch.start_host_watch(terminate=fired.set)
            self.assertIsNotNone(thread)
            self.assertTrue(fired.wait(2), "terminate must fire once host is gone")


if __name__ == "__main__":
    unittest.main()
