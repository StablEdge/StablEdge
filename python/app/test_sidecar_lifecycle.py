import unittest
from unittest.mock import patch

from app import main


class SidecarLifecycleCleanupTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        main._cleanup_started = False
        main._cleanup_lock = None

    async def test_cleanup_runs_registered_resources(self) -> None:
        with patch("app.skills.watcher.stop_watcher") as stop_watcher:
            await main.cleanup_sidecar_resources()

        stop_watcher.assert_called_once_with()

    async def test_cleanup_continues_after_individual_failure(self) -> None:
        with patch("app.skills.watcher.stop_watcher", side_effect=RuntimeError("boom")):
            await main.cleanup_sidecar_resources()


if __name__ == "__main__":
    unittest.main()
