"""快照键 `question_rules`：适用时进 system 快照段，否则整段跳过；周期中途变为适用经 head 发一次；压缩后不补发。"""

from __future__ import annotations

from app.agent.prompts import build_system_snapshot, snapshot_head_values
from app.agent.prompts.definition import (
    NOT_REISSUED_HEAD_KEYS,
    STATE_VERSION,
    snapshot_baseline,
    turn_head_values,
    value_fingerprint,
)
from app.agent.prompts.definition_keys import (
    HEAD_KEYS,
    HEAD_PLUGINS,
    HEAD_QUESTION_RULES,
    SNAPSHOT_HEAD_KEYS,
)
from app.agent.prompts.question_rules import QUESTION_RULES
from app.api.agent.contracts import HistoryItem
from app.api.agent.definition_message import decide_turn_head
from app.tools.question_constants import QUESTION_ELIGIBLE_KEY

_RULES_LEAD = "This conversation is linked to other conversations (main/co-conversation)"


def _state(**extra):
    return {
        "chat_mode": "agent",
        "project_instructions_snapshot": {"content": "根规则"},
        "project_agent_instructions": "根规则",
        **extra,
    }


def _user(keys: dict[str, str] | None = None) -> HistoryItem:
    state = {"v": STATE_VERSION, "keys": keys} if keys else None
    return HistoryItem(type="human", role="user", content="hi", definition_state=state)


def test_key_is_a_snapshot_key_after_plugins() -> None:
    assert SNAPSHOT_HEAD_KEYS[-1] == HEAD_QUESTION_RULES
    assert HEAD_KEYS.index(HEAD_QUESTION_RULES) == HEAD_KEYS.index(HEAD_PLUGINS) + 1
    assert HEAD_QUESTION_RULES in NOT_REISSUED_HEAD_KEYS


def test_rules_text_is_the_final_wording() -> None:
    lines = QUESTION_RULES.splitlines()
    assert len(lines) == 5
    assert lines[0].startswith(_RULES_LEAD) and "Pending decisions" in lines[0]
    # 只靠 peer 收发消息的普通对话不再适用，文案只描述主从关联。
    assert "receives messages" not in QUESTION_RULES
    assert lines[-1].startswith("If you cannot continue this turn without the answer, use ask_user instead")


def test_eligible_main_agent_gets_rules_in_system_snapshot() -> None:
    state = _state(**{QUESTION_ELIGIBLE_KEY: True})
    snapshot = build_system_snapshot(state, root_instructions=True)
    assert snapshot.content.count(QUESTION_RULES) == 1
    assert snapshot.baseline[HEAD_QUESTION_RULES] == value_fingerprint(QUESTION_RULES)


def test_not_eligible_skips_the_section_without_none() -> None:
    for state in (_state(), _state(**{QUESTION_ELIGIBLE_KEY: False})):
        snapshot = build_system_snapshot(state, root_instructions=True)
        assert _RULES_LEAD not in snapshot.content
        assert "(none)" not in snapshot.content
        assert snapshot.baseline[HEAD_QUESTION_RULES] is None
        assert snapshot_head_values(state)[HEAD_QUESTION_RULES] == ""


def test_subagent_never_gets_rules() -> None:
    state = _state(**{QUESTION_ELIGIBLE_KEY: True, "subagent_worker_id": "w-1"})
    assert snapshot_head_values(state)[HEAD_QUESTION_RULES] == ""


def test_becoming_eligible_mid_cycle_sends_rules_once_via_head() -> None:
    baseline = snapshot_baseline(snapshot_head_values(_state()))
    values = {HEAD_QUESTION_RULES: QUESTION_RULES}
    head, seen = decide_turn_head(values, [_user()], baseline)
    assert head.entries[HEAD_QUESTION_RULES] == QUESTION_RULES
    sent = {HEAD_QUESTION_RULES: seen[HEAD_QUESTION_RULES]}
    again, _ = decide_turn_head(values, [_user(), _user(sent)], baseline)
    assert HEAD_QUESTION_RULES not in again.entries


def test_eligible_from_cycle_start_is_not_repeated_in_head() -> None:
    baseline = snapshot_baseline(snapshot_head_values(_state(**{QUESTION_ELIGIBLE_KEY: True})))
    head, _ = decide_turn_head({HEAD_QUESTION_RULES: QUESTION_RULES}, [_user()], baseline)
    assert HEAD_QUESTION_RULES not in head.entries


def test_rules_are_not_reissued_after_compaction() -> None:
    assert HEAD_QUESTION_RULES not in turn_head_values({HEAD_QUESTION_RULES: QUESTION_RULES, "scope": "s"})
