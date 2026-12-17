"""安装审批卡载荷（结构文档 §2.1）：MCP 与 CLI 两种 subject、env 只带名、非法值拒绝。"""

from __future__ import annotations

import unittest

from app.install_approval.ask import approval_id_for, event_extra_for
from app.install_approval.constants import (
    APPROVAL_KIND_ABILITY_INSTALL,
    APPROVAL_SCOPE_SINGLE_CALL,
    SOURCE_CONFIG,
    SOURCE_WINGET,
    SUBJECT_CLI,
    SUBJECT_MCP,
)
from app.install_approval.payload import build_item, build_payload, item_from_host


class PayloadTests(unittest.TestCase):
    def test_mcp_payload_from_host_preview(self) -> None:
        server = {
            "name": "fs",
            "command": "npx",
            "args": ["-y", "pkg", 3],
            "env_names": ["GITHUB_TOKEN"],
            "risk": ["has_env_secrets"],
            "env": {"GITHUB_TOKEN": "secret-value"},
        }
        payload = build_payload(SUBJECT_MCP, "tok", [item_from_host(server, SOURCE_CONFIG)])
        self.assertEqual(
            payload,
            {
                "kind": APPROVAL_KIND_ABILITY_INSTALL,
                "subject": SUBJECT_MCP,
                "preview_token": "tok",
                "items": [
                    {
                        "name": "fs",
                        "command": "npx",
                        "args": ["-y", "pkg"],
                        "env_names": ["GITHUB_TOKEN"],
                        "source": SOURCE_CONFIG,
                        "risk": ["has_env_secrets"],
                    }
                ],
            },
        )
        self.assertNotIn("secret-value", repr(payload))

    def test_cli_payload(self) -> None:
        item = build_item(
            name="rg", command="winget", args=["install", "rg"], env_names=[], source=SOURCE_WINGET, risk=[]
        )
        payload = build_payload(SUBJECT_CLI, "tok-cli", [item])
        self.assertEqual(payload["subject"], SUBJECT_CLI)
        self.assertEqual(payload["items"][0]["source"], SOURCE_WINGET)

    def test_invalid_source_and_subject_raise(self) -> None:
        with self.assertRaises(ValueError):
            build_item(name="x", command="x", args=[], env_names=[], source="brew", risk=[])
        with self.assertRaises(ValueError):
            build_payload("plugin", "tok", [])

    def test_event_extra_and_approval_id(self) -> None:
        extra = event_extra_for({"subagent_worker_id": "w1", "ignored": "x"})
        self.assertEqual(
            extra,
            {
                "kind": APPROVAL_KIND_ABILITY_INSTALL,
                "approval_scope": APPROVAL_SCOPE_SINGLE_CALL,
                "subagent_worker_id": "w1",
            },
        )
        self.assertEqual(approval_id_for("t1", "mcp_install", "c1"), "t1:mcp_install:c1")


if __name__ == "__main__":
    unittest.main()
