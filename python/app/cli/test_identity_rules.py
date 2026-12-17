"""带本人身份 CLI / 远程 MCP 规则：sidecar 镜像与宿主 JSON 逐字段一致、共用向量、glab api 参数矩阵（0.4.7 P3）。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from app.cli import identity_rules
from app.cli.identity_classify import (
    VERDICT_DENIED,
    VERDICT_NONE,
    VERDICT_READ,
    VERDICT_WRITE,
    classify,
    mcp_tool_verdict,
    normalize_program,
)

_HOST_DIR = Path(__file__).resolve().parents[3] / "src-tauri" / "src" / "cli"
_NOTE_KEYS = {"note"}


def _strip_notes(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: _strip_notes(item) for key, item in value.items() if key not in _NOTE_KEYS}
    if isinstance(value, list):
        return [_strip_notes(item) for item in value]
    return value


def _host_entries() -> list[dict[str, Any]]:
    data = json.loads((_HOST_DIR / "identity_rules.json").read_text(encoding="utf-8"))
    return _strip_notes(data["entries"])


def _vectors_file() -> dict[str, Any]:
    return json.loads((_HOST_DIR / "identity_rules_vectors.json").read_text(encoding="utf-8"))


def _vectors() -> list[dict[str, str]]:
    return _vectors_file()["cases"]


def _mcp_tool_vectors() -> list[dict[str, str]]:
    return _vectors_file()["mcp_tool_cases"]


def _normalized(entry: dict[str, Any]) -> dict[str, Any]:
    """两边缺省字段口径一致：宿主 serde 缺省为空表。"""
    out = dict(entry)
    for key in (
        "programs",
        "packages",
        "url_prefixes",
        "identity_env",
        "denied",
        "write",
        "write_verbs",
        "write_tools",
        "denied_tools",
    ):
        out.setdefault(key, [])
    out["denied"] = [{"with_flags": [], **rule} for rule in out["denied"]]
    out["write"] = [{"with_flags": [], **rule} for rule in out["write"]]
    return out


def test_sidecar_mirror_matches_host_rules_json() -> None:
    host = [_normalized(entry) for entry in _host_entries()]
    mirror = [_normalized(entry) for entry in identity_rules.ENTRIES]
    assert mirror == host


@pytest.mark.parametrize("case", _vectors(), ids=lambda case: case["command"])
def test_shared_vectors(case: dict[str, str]) -> None:
    assert classify(case["command"]) == case["verdict"], case.get("note", "")


@pytest.mark.parametrize("case", _mcp_tool_vectors(), ids=lambda case: f"{case['entry']}:{case['tool']}")
def test_shared_mcp_tool_vectors(case: dict[str, str]) -> None:
    assert mcp_tool_verdict(case["entry"], case["tool"]) == case["verdict"], case.get("note", "")


def test_remote_mcp_tool_rules_do_not_overlap() -> None:
    for entry in identity_rules.ENTRIES:
        write = {rule["tool"].lower() for rule in entry.get("write_tools", [])}
        denied = {rule["tool"].lower() for rule in entry.get("denied_tools", [])}
        assert not write & denied, entry["id"]
        if write or denied:
            assert entry["kind"] == identity_rules.KIND_REMOTE_MCP, entry["id"]


@pytest.mark.parametrize(
    "command",
    [
        "glab api projects/1/issues",
        "glab api -X GET projects/1/issues",
        "glab api --method get projects/1/issues",
        "glab api --method=GET projects/1/issues",
        "glab api -XGET projects/1/issues",
        "glab api graphql",
    ],
)
def test_glab_api_reads(command: str) -> None:
    assert classify(command) == VERDICT_READ


@pytest.mark.parametrize(
    "command",
    [
        "glab api -X POST projects/1/issues",
        "glab api -X PATCH projects/1/issues/2",
        "glab api --method DELETE projects/1/issues/2",
        "glab api --method=PUT projects/1/issues/2",
        "glab api -XPOST projects/1/issues",
        "glab api projects/1/issues -X",
        "glab api projects/1/issues -X --paginate",
        "glab api projects/1/issues/2 -f state_event=close",
        "glab api projects/1/issues/2 -F state_event=close",
        "glab api projects/1/issues/2 -fstate_event=close",
        "glab api projects/1/issues/2 --field a=b",
        "glab api projects/1/issues/2 --raw-field a=b",
        "glab api projects/1/issues/2 --raw-field=a=b",
        "glab api projects/1/issues/2/notes --input body.json",
        "glab api projects/1/issues/2/notes --input -",
        "glab api -X GET projects/1/issues -f scope=all",
        "glab api graphql -f query='{ currentUser { username } }'",
        "glab api graphql --input q.graphql",
        'glab api graphql "mutation { createNote }"',
        "glab api --hostname gitlab.example.com projects/1/issues",
        "glab api --hostname=gitlab.example.com projects/1/issues",
        "GITLAB_TOKEN=x glab api projects/1/issues",
    ],
)
def test_glab_api_writes(command: str) -> None:
    assert classify(command) == VERDICT_WRITE


@pytest.mark.parametrize(
    "command",
    ["glab auth logout", "glab config set editor vim", "glab auth login --insecure-storage"],
)
def test_glab_denied(command: str) -> None:
    assert classify(command) == VERDICT_DENIED


def test_aliases_and_normalization() -> None:
    assert normalize_program("C:\\Tools\\GLAB.EXE") == "glab"
    assert normalize_program("/usr/bin/lark-cli") == "lark-cli"
    assert classify("feishu im +send") == VERDICT_NONE
    assert classify("feishu im +send", {"feishu": "lark-cli"}) == VERDICT_WRITE
    assert classify("feishu auth logout", {"feishu": "lark-cli"}) == VERDICT_DENIED
    assert classify("x=$(glab,issue)") == VERDICT_WRITE
