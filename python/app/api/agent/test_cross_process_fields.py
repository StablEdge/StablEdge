"""手写对齐的跨进程字段：前端 / Host 与 sidecar 两端名字必须一致（codegen 化之前的护栏）。"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.agent.prompts import scope_hint
from app.api.agent.contracts import HistoryItem

DESKTOP_ROOT = Path(__file__).resolve().parents[4]
SCOPE_ROUTE = DESKTOP_ROOT / "src-tauri" / "src" / "security" / "server" / "routes" / "scope.rs"
HISTORY_ASSEMBLY = DESKTOP_ROOT / "src" / "stores" / "historyAssembly.ts"
LEGACY_NOTE_FIELD = "legacy_worktree_note"


def _source(path: Path) -> str:
    if not path.is_file():
        pytest.skip(f"源码不在：{path}")
    return path.read_text(encoding="utf-8")


def _rust_struct_fields(source: str, name: str) -> list[str]:
    body = re.search(rf"struct {name} \{{(.*?)\n\}}", source, re.S)
    assert body, name
    return re.findall(r"^\s+(?:pub(?:\([a-z]+\))? )?([a-z_]+):", body.group(1), re.M)


def test_worktree_fields_match_the_host_response() -> None:
    source = _source(SCOPE_ROUTE)
    assert _rust_struct_fields(source, "ScopeWorktree") == list(scope_hint._WORKTREE_FIELDS)
    pinned = re.search(r"SIDECAR_WORKTREE_FIELDS: \[&str; \d+\] = \[(.*?)\];", source, re.S)
    assert pinned
    assert re.findall(r'"([a-z_]+)"', pinned.group(1)) == list(scope_hint._WORKTREE_FIELDS)
    assert "worktree" in _rust_struct_fields(source, "AccessScopeResponse")


def test_legacy_worktree_note_matches_the_frontend_history() -> None:
    assert LEGACY_NOTE_FIELD in HistoryItem.model_fields
    assert f"{LEGACY_NOTE_FIELD}: true" in _source(HISTORY_ASSEMBLY)
