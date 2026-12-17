"""general_settings_store: persist Agent safety confirmation across restarts."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from app.config import config
from app.general_settings_store import (
    GENERAL_SETTINGS_FILENAME,
    apply_snapshot,
    load_general_settings,
    save_general_settings,
    snapshot_from_config,
)


class GeneralSettingsStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self._orig = snapshot_from_config()
        self._orig_user_root = config.user_root
        self._tmpdir = tempfile.TemporaryDirectory()
        config.user_root = self._tmpdir.name

    def tearDown(self) -> None:
        apply_snapshot(self._orig)
        config.user_root = self._orig_user_root
        self._tmpdir.cleanup()

    def test_subagent_concurrency_round_trips_and_rejects_out_of_range(self) -> None:
        config.subagent_max_concurrency = 3
        self.assertTrue(save_general_settings())
        config.subagent_max_concurrency = 6
        self.assertTrue(load_general_settings())
        self.assertEqual(config.subagent_max_concurrency, 3)
        for invalid in (0, 7, "x", True):
            apply_snapshot({"subagent_max_concurrency": invalid})
            self.assertEqual(config.subagent_max_concurrency, 3)

    def test_shadow_excludes_round_trip_normalized_and_reject_non_list(self) -> None:
        config.subagent_shadow_excludes = ["secret/", "*.psd"]
        self.assertTrue(save_general_settings())
        config.subagent_shadow_excludes = []
        self.assertTrue(load_general_settings())
        self.assertEqual(config.subagent_shadow_excludes, ["secret/", "*.psd"])
        apply_snapshot({"subagent_shadow_excludes": [" a/ ", "", "a/", "b\nc"]})
        self.assertEqual(config.subagent_shadow_excludes, ["a/"])
        for invalid in ("a/", [1], {"a": 1}):
            apply_snapshot({"subagent_shadow_excludes": invalid})
            self.assertEqual(config.subagent_shadow_excludes, ["a/"])

    def test_save_then_load_restores_safety_confirmation(self) -> None:
        config.agent_safety_confirmation_enabled = False
        config.approval_timeout_seconds = 180
        config.harness_enabled = False
        config.lite_granular_todos_enabled = True
        config.max_iterations = 12
        config.prompt_cache_ttl = "5m"
        self.assertTrue(save_general_settings())

        path = Path(self._tmpdir.name) / GENERAL_SETTINGS_FILENAME
        self.assertTrue(path.is_file())
        raw = json.loads(path.read_text(encoding="utf-8"))
        self.assertFalse(raw["agent_safety_confirmation_enabled"])
        self.assertEqual(raw["approval_timeout_seconds"], 180)
        self.assertEqual(raw["prompt_cache_ttl"], "5m")

        # Simulate sidecar restart defaults.
        config.agent_safety_confirmation_enabled = True
        config.approval_timeout_seconds = 120
        config.harness_enabled = True
        config.lite_granular_todos_enabled = False
        config.max_iterations = 0
        config.prompt_cache_ttl = "1h"

        self.assertTrue(load_general_settings())
        self.assertFalse(config.agent_safety_confirmation_enabled)
        self.assertEqual(config.approval_timeout_seconds, 180)
        self.assertFalse(config.harness_enabled)
        self.assertTrue(config.lite_granular_todos_enabled)
        self.assertEqual(config.max_iterations, 12)
        self.assertEqual(config.prompt_cache_ttl, "5m")

    def test_load_missing_file_is_noop(self) -> None:
        config.agent_safety_confirmation_enabled = True
        self.assertFalse(load_general_settings())
        self.assertTrue(config.agent_safety_confirmation_enabled)

    def test_save_without_user_root_fails(self) -> None:
        config.user_root = ""
        self.assertFalse(save_general_settings())


if __name__ == "__main__":
    unittest.main()
