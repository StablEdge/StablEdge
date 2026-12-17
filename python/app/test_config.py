"""P10-4 unit tests for app.config.

Locks AppConfig defaults, AGENT_-prefixed environment overrides, and the DAB
API base derivation. These behaviours are consumed by multiple call sites
(sidecar startup, scope-guard fallbacks, llm proxy) so any drift must surface
in CI rather than at integration time.
"""

from __future__ import annotations

import os
import unittest
from collections.abc import Iterable
from unittest.mock import patch

from pydantic import ValidationError

from app.config import (
    HOST_ENV,
    AppConfig,
    ModelAssignments,
    derive_desktop_agent_api_base,
    model_assignments,
)


def _env_without_agent_prefix(extra: dict[str, str] | None = None) -> dict[str, str]:
    """Build a fresh `os.environ` snapshot with all `AGENT_*` keys stripped.

    `pydantic-settings` reads env vars eagerly when `AppConfig()` is constructed,
    so any leftover `AGENT_*` from the host shell (CI runner, dev machine) would
    silently override defaults and make this test suite flaky. Tests pin to a
    sanitized environment plus an explicit overlay.
    """
    base = {k: v for k, v in os.environ.items() if not k.startswith("AGENT_")}
    if extra:
        base.update(extra)
    return base


def _patch_clean_env(extra: dict[str, str] | None = None) -> Iterable[None]:
    return patch.dict("os.environ", _env_without_agent_prefix(extra), clear=True)


class AppConfigDefaultsTests(unittest.TestCase):
    def test_defaults_match_p4_baseline(self) -> None:
        with _patch_clean_env():
            cfg = AppConfig()
        self.assertEqual(cfg.host, "127.0.0.1")
        self.assertEqual(cfg.port, 0)
        self.assertEqual(cfg.rust_security_url, "http://127.0.0.1:0")
        self.assertEqual(cfg.sidecar_shutdown_token, "")
        self.assertEqual(cfg.knowledge_base_path, "")
        self.assertEqual(cfg.user_root, "")
        self.assertEqual(cfg.conversations_dir, "")
        self.assertEqual(cfg.skills_dir, "")
        self.assertEqual(cfg.cache_dir, "")
        self.assertEqual(cfg.tenant_id, "")
        self.assertEqual(cfg.user_id, "")
        self.assertEqual(cfg.department_id, "")
        self.assertEqual(cfg.kb_embedding_model, "")
        self.assertEqual(cfg.kb_db_path, "")
        self.assertEqual(cfg.max_iterations, 0)
        self.assertEqual(cfg.approval_timeout_seconds, 120)

    def test_approval_timeout_preserves_rule_proposal_ttl_margin(self) -> None:
        self.assertEqual(AppConfig(approval_timeout_seconds=60).approval_timeout_seconds, 60)
        self.assertEqual(AppConfig(approval_timeout_seconds=360).approval_timeout_seconds, 360)
        with self.assertRaises(ValidationError):
            AppConfig(approval_timeout_seconds=59)
        with self.assertRaises(ValidationError):
            AppConfig(approval_timeout_seconds=361)


class AppConfigEnvOverrideTests(unittest.TestCase):
    def test_env_prefix_is_agent_underscore(self) -> None:
        # 前缀生效用非监听地址的字段证明；AGENT_HOST 只接受回环，单独在下面的用例里锁。
        with _patch_clean_env(
            {
                "AGENT_PORT": "5022",
                "AGENT_TENANT_ID": "t-42",
                "AGENT_KB_CHUNK_TOKENS": "256",
            }
        ):
            cfg = AppConfig()
            self.assertEqual(cfg.port, 5022)
            self.assertEqual(cfg.tenant_id, "t-42")
            self.assertEqual(cfg.kb_chunk_tokens, 256)
            self.assertEqual(cfg.host, "127.0.0.1")

    def test_unprefixed_env_does_not_leak_in(self) -> None:
        # `HOST` without the AGENT_ prefix must not override the default,
        # otherwise tenancy / topology env vars from the OS would silently
        # bind sidecar to a different address. Sanitized environment also
        # ensures any host-side `AGENT_*` doesn't slip through.
        with _patch_clean_env({"HOST": "10.0.0.1", "PORT": "9999"}):
            cfg = AppConfig()
            self.assertEqual(cfg.host, "127.0.0.1")
            self.assertEqual(cfg.port, 0)


class AppConfigHostLoopbackTests(unittest.TestCase):
    """sidecar 只听回环：非回环的 AGENT_HOST 让配置构造失败（fail closed）。"""

    def test_env_var_name_is_agent_host(self) -> None:
        self.assertEqual(HOST_ENV, "AGENT_HOST")

    def test_default_host_is_ipv4_loopback(self) -> None:
        with _patch_clean_env():
            self.assertEqual(AppConfig().host, "127.0.0.1")

    def test_loopback_hosts_are_accepted(self) -> None:
        for host in ("127.0.0.1", "localhost"):
            with self.subTest(host=host), _patch_clean_env({"AGENT_HOST": host}):
                self.assertEqual(AppConfig().host, host)

    def test_non_loopback_hosts_are_rejected_with_actionable_message(self) -> None:
        # ::1 也拒（只认 IPv4 回环）。
        for host in ("0.0.0.0", "192.168.1.20", "10.0.0.1", "::1", "::", ""):
            with self.subTest(host=host), _patch_clean_env({"AGENT_HOST": host}):
                with self.assertRaises(ValidationError) as caught:
                    AppConfig()
                message = str(caught.exception)
                self.assertIn("AGENT_HOST", message)
                self.assertIn(repr(host), message)
                self.assertIn("回环", message)


class DesktopAgentApiBaseTests(unittest.TestCase):
    """DAB API base 只能由调用方（凭据租约）给出的源站推导。

    没有任何全局回落：源站与 token 必须同源，否则"新 token 打到旧源站"会以一次
    无从复现的 401 呈现。
    """

    # 测的是路径推导，和具体域名无关：公网主机表换成示例域名，测试里不写真实后端地址。
    @patch("app.config._PUBLIC_AGENT_HOSTS", {"example.com", "www.example.com"})
    def test_public_host_uses_the_nginx_rewritten_prefix(self) -> None:
        self.assertEqual(
            derive_desktop_agent_api_base("https://example.com/"),
            "https://example.com/api/v1/desktop",
        )
        self.assertEqual(
            derive_desktop_agent_api_base("https://www.example.com"),
            "https://www.example.com/api/v1/desktop",
        )

    def test_direct_origin_uses_the_service_prefix(self) -> None:
        self.assertEqual(
            derive_desktop_agent_api_base("http://10.0.0.91:5014"),
            "http://10.0.0.91:5014/api/v1/desktop-agent",
        )

    def test_missing_origin_derives_nothing(self) -> None:
        # 空串必须原样传出去，让调用方 fail-fast，而不是拼出一个只含路径的 URL。
        self.assertEqual(derive_desktop_agent_api_base(""), "")


class ModelAssignmentsTests(unittest.TestCase):
    def test_set_and_get_snapshot(self) -> None:
        ma = ModelAssignments()
        ma.set("planner", "claude-3-7")
        ma.set("worker", "gpt-4o-mini")
        snapshot = ma.get_snapshot()
        self.assertEqual(snapshot, {"planner": "claude-3-7", "worker": "gpt-4o-mini"})

    def test_to_dict_returns_independent_copy(self) -> None:
        ma = ModelAssignments()
        ma.set("planner", "claude")
        d = ma.to_dict()
        d["planner"] = "mutated"
        # Internal state must not be affected by mutating the snapshot.
        self.assertEqual(ma.get_snapshot()["planner"], "claude")

    def test_contains_membership_check(self) -> None:
        ma = ModelAssignments()
        ma.set("planner", "claude")
        self.assertIn("planner", ma)
        self.assertNotIn("missing", ma)

    def test_remove_is_safe_for_present_and_missing_slots(self) -> None:
        ma = ModelAssignments()
        ma.set("planner", "claude")
        self.assertEqual(ma.remove("planner"), "claude")
        self.assertIsNone(ma.remove("planner"))
        self.assertEqual(ma.to_dict(), {})

    def test_clear_removes_all_slots(self) -> None:
        ma = ModelAssignments()
        ma.set("agent", "claude")
        ma.set("planner", "gpt")
        ma.clear()
        self.assertEqual(ma.to_dict(), {})

    def test_module_level_singleton_is_model_assignments_type(self) -> None:
        self.assertIsInstance(model_assignments, ModelAssignments)


if __name__ == "__main__":
    unittest.main()
