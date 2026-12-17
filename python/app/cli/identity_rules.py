"""带本人身份（identity_bearing）的 CLI / 远程 MCP 规则表（0.4.7 P3，方案 §3 / §A8）。

宿主 ``src-tauri/src/cli/identity_rules.json`` 的镜像（sidecar 打包后读不到宿主源码目录，所以用常量）。
两边逐字段一致由 ``test_identity_rules.py`` 守着；判定算法在 ``identity_classify.py``。
推荐目录（``src-tauri/src/cli/catalog/data``）只给 identity_bearing，写 / 禁用规则唯一来源是宿主
``identity_rules.json``（本文件是它的镜像）。
"""

from __future__ import annotations

from typing import Any

KIND_CLI = "cli"
KIND_REMOTE_MCP = "remote_mcp"

_LARK_DWS_WRITE_VERBS = [
    "create", "update", "patch", "delete", "remove", "send", "reply", "forward", "recall", "approve",
    "reject", "transfer", "cancel", "withdraw", "complete", "done", "close", "reopen", "comment", "note",
    "merge", "add", "set", "upload", "revoke", "edit", "move", "rename", "archive", "assign", "invite",
    "submit", "publish", "post", "put", "write", "import", "accept", "decline", "rollback", "run",
]  # fmt: skip

_GLAB_WRITE_VERBS = [
    "create", "update", "patch", "delete", "remove", "send", "reply", "approve", "revoke", "cancel",
    "close", "reopen", "comment", "note", "merge", "rebase", "add", "set", "upload", "edit", "move",
    "rename", "archive", "assign", "subscribe", "unsubscribe", "submit", "publish", "post", "put", "write",
    "import", "accept", "retry", "run", "trigger", "fork", "transfer", "unarchive", "login",
]  # fmt: skip


def _rule(prefix: list[str], status: str, **extra: Any) -> dict[str, Any]:
    return {"prefix": prefix, "status": status, **extra}


def _tool(name: str, status: str) -> dict[str, Any]:
    return {"tool": name, "status": status}


ENTRIES: list[dict[str, Any]] = [
    {
        "id": "lark-cli",
        "kind": KIND_CLI,
        "identity_bearing": True,
        "programs": ["lark-cli"],
        "packages": ["@larksuite/cli"],
        "identity_env": [],
        "denied": [
            _rule(["config", "set"], "verified"),
            _rule(["auth", "logout"], "verified"),
            _rule(["event", "consume"], "verified"),
            _rule([], "verified", with_flags=["--yes", "-y"]),
        ],
        "write": [
            _rule(["im", "+send"], "verified"),
            _rule(["task", "+complete"], "verified"),
            _rule(["task", "+reopen"], "inferred"),
            _rule(["task", "+update"], "inferred"),
            _rule(["task", "+comment"], "inferred"),
            _rule(["task", "+assign"], "inferred"),
            _rule(["approval", "tasks", "approve"], "verified"),
            _rule(["approval", "tasks", "reject"], "inferred"),
            _rule(["approval", "tasks", "transfer"], "inferred"),
            _rule(
                ["api"],
                "inferred",
                http_api={
                    "method_flags": ["-X", "--method"],
                    "method_positional": True,
                    "read_methods": ["GET"],
                    "body_flags": ["-d", "--data", "--body", "--file", "--params"],
                    "graphql_endpoints": [],
                    "graphql_write_keyword": "",
                    "identity_flags": ["--as", "--profile"],
                },
            ),
        ],
        "write_verbs": _LARK_DWS_WRITE_VERBS,
    },
    {
        "id": "dws",
        "kind": KIND_CLI,
        "identity_bearing": True,
        "programs": ["dws"],
        "packages": ["dingtalk-workspace-cli"],
        "identity_env": [],
        "denied": [
            _rule(["upgrade"], "verified"),
            _rule(["auth", "export"], "verified"),
            _rule(["auth", "logout"], "verified"),
            _rule(["event"], "verified"),
            _rule([], "verified", with_flags=["-y", "--yes"]),
        ],
        "write": [
            _rule(["todo", "task", "done"], "verified"),
            _rule(["oa", "approval", "approve"], "verified"),
            _rule(["oa", "approval", "reject"], "inferred"),
        ],
        "write_verbs": _LARK_DWS_WRITE_VERBS,
    },
    {
        "id": "glab",
        "kind": KIND_CLI,
        "identity_bearing": True,
        "programs": ["glab"],
        "packages": [],
        "identity_env": ["GITLAB_HOST", "GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "GITLAB_URI"],
        "denied": [
            _rule(["auth", "logout"], "verified"),
            _rule(["config", "set"], "verified"),
            _rule(["auth", "login"], "verified", with_flags=["--insecure-storage"]),
        ],
        "write": [
            _rule(
                ["api"],
                "verified",
                http_api={
                    "method_flags": ["-X", "--method"],
                    "method_positional": False,
                    "read_methods": ["GET"],
                    "body_flags": ["-f", "-F", "--field", "--raw-field", "--input"],
                    "graphql_endpoints": ["graphql"],
                    "graphql_write_keyword": "mutation",
                    "identity_flags": ["--hostname"],
                },
            ),
            _rule(["auth", "login"], "inferred"),
            _rule(["mr", "create"], "inferred"),
            _rule(["mr", "merge"], "inferred"),
            _rule(["mr", "note"], "inferred"),
            _rule(["mr", "approve"], "inferred"),
            _rule(["mr", "unapprove"], "inferred"),
            _rule(["mr", "revoke"], "inferred"),
            _rule(["mr", "close"], "inferred"),
            _rule(["mr", "reopen"], "inferred"),
            _rule(["mr", "update"], "inferred"),
            _rule(["mr", "rebase"], "inferred"),
            _rule(["mr", "delete"], "inferred"),
            _rule(["mr", "todo"], "inferred"),
            _rule(["issue", "create"], "inferred"),
            _rule(["issue", "close"], "inferred"),
            _rule(["issue", "reopen"], "inferred"),
            _rule(["issue", "note"], "inferred"),
            _rule(["issue", "update"], "inferred"),
        ],
        "write_verbs": _GLAB_WRITE_VERBS,
    },
    {
        "id": "linear-mcp",
        "kind": KIND_REMOTE_MCP,
        "identity_bearing": True,
        "url_prefixes": ["https://mcp.linear.app/"],
        "write_tools": [
            _tool("update_issue", "inferred"),
            _tool("save_issue", "inferred"),
            _tool("create_issue", "inferred"),
            _tool("create_comment", "inferred"),
            _tool("save_comment", "inferred"),
        ],
        "denied_tools": [
            _tool("delete_issue", "inferred"),
            _tool("delete_comment", "inferred"),
        ],
    },
]


def cli_entries() -> list[dict[str, Any]]:
    """带本人身份的 CLI 条目。"""
    return [entry for entry in ENTRIES if entry.get("identity_bearing") and entry.get("kind") == KIND_CLI]


def remote_mcp_entry(entry_id: str) -> dict[str, Any] | None:
    """按 id 取带本人身份的远程 MCP 条目。"""
    return next(
        (
            entry
            for entry in ENTRIES
            if entry.get("identity_bearing") and entry.get("kind") == KIND_REMOTE_MCP and entry.get("id") == entry_id
        ),
        None,
    )
