"""direct 实例交付结果：宿主新建的空实例带提示，复用的实例不带；找不到实例时的报错提到跨对话。"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from app.agent.subagent_runtime import constants as sc
from app.tools import delegate_constants as dc
from app.tools import delegate_dialog
from app.tools.delegate_run_steps import success_result

HOST_STATE_ROUTE = (
    Path(__file__).resolve().parents[3] / "src-tauri" / "src" / "security" / "server" / "routes" / "subagent_state.rs"
)


def _run(acquired: dict[str, Any], *, fork_run: Any = None) -> SimpleNamespace:
    return SimpleNamespace(
        name="operator",
        worker_id="w1",
        worktree=None,
        uses_instance=True,
        instance_id="version-docs-b",
        instance_thread_id="subagent-instance-abc",
        acquired=acquired,
        fork_run=fork_run,
    )


def _payload(run: SimpleNamespace) -> dict[str, Any]:
    text, _status = success_result(run, None, {"revision": 1, "status": "idle"}, "做完了", False)
    return json.loads(text)


def test_newly_created_instance_carries_note() -> None:
    payload = _payload(_run({dc.SUBAGENT_INSTANCE_CREATED_FIELD: True, "revision": 0}))
    note = payload[dc.SUBAGENT_NEW_INSTANCE_NOTE_FIELD]
    assert "新建的实例 `version-docs-b`" in note
    assert "不会被带过来" in note
    assert payload["reused"] is False


def test_reused_instance_has_no_note() -> None:
    payload = _payload(_run({dc.SUBAGENT_INSTANCE_CREATED_FIELD: False, "revision": 3}))
    assert dc.SUBAGENT_NEW_INSTANCE_NOTE_FIELD not in payload
    assert payload["reused"] is True


def test_host_without_created_field_has_no_note() -> None:
    assert dc.SUBAGENT_NEW_INSTANCE_NOTE_FIELD not in _payload(_run({"revision": 0}))


def test_created_field_matches_host_constant() -> None:
    source = HOST_STATE_ROUTE.read_text(encoding="utf-8")
    assert f'const INSTANCE_CREATED_FIELD: &str = "{dc.SUBAGENT_INSTANCE_CREATED_FIELD}";' in source


def test_inherit_context_run_has_no_note() -> None:
    run = _run({dc.SUBAGENT_INSTANCE_CREATED_FIELD: True, "revision": 0}, fork_run=object())
    assert dc.SUBAGENT_NEW_INSTANCE_NOTE_FIELD not in _payload(run)


def test_instance_unavailable_mentions_other_thread() -> None:
    gone = json.loads(delegate_dialog.dialog_error(sc.ERR_INSTANCE_UNAVAILABLE))
    assert gone["error"]["code"] == sc.ERR_INSTANCE_UNAVAILABLE
    assert "也可能属于另一个对话" in gone["error"]["message"]
