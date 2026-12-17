"""换项目说明：负责人只在切换后那一轮看到，成员按自己见过的次数判断。"""

from __future__ import annotations

from app.agent.team.contracts import TeamTurnContext
from app.agent.team.workspace_notes import LEAD_NOTE, MEMBER_NOTE, lead_note, member_note, workspace_epoch


def test_lead_note_follows_host_flag() -> None:
    assert lead_note({"workspace_changed": True}) == LEAD_NOTE
    assert lead_note({"workspace_changed": False}) == ""
    assert lead_note(None) == ""


def test_member_note_needs_history_and_a_newer_epoch() -> None:
    team = {"workspace_epoch": 2}
    assert member_note(team, {"workspace_epoch": 1}, has_history=True) == MEMBER_NOTE
    assert member_note(team, {}, has_history=True) == MEMBER_NOTE
    assert member_note(team, {"workspace_epoch": 2}, has_history=True) == ""
    assert member_note(team, {"workspace_epoch": 1}, has_history=False) == ""
    assert member_note({}, {}, has_history=True) == ""


def test_epoch_tolerates_bad_values() -> None:
    assert workspace_epoch({"workspace_epoch": "3"}) == 3
    assert workspace_epoch({"workspace_epoch": "x"}) == 0
    assert workspace_epoch({"workspace_epoch": -1}) == 0


def test_contract_accepts_host_fields_and_defaults_old_hosts() -> None:
    role = {"id": "r", "name": "R", "capability": "readonly"}
    base = {"team_id": "t", "team_name": "T", "budget_tokens": 0, "lead": role, "members": [{**role, "id": "m"}]}
    old = TeamTurnContext.model_validate(base)
    assert (old.workspace_epoch, old.workspace_changed) == (0, False)
    new = TeamTurnContext.model_validate({**base, "workspace_epoch": 2, "workspace_changed": True})
    assert new.to_state("hi")["workspace_changed"] is True
