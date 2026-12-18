"""轮初 head 判断：历史里的 definitionState 与旧版工作树说明。"""

from __future__ import annotations

import pytest

from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX
from app.agent.nodes.definition_reissue import CONTEXT_RESET_TEXT
from app.agent.prompts.definition import (
    CLEARED_VALUE,
    STATE_VERSION,
    UNKNOWN_FINGERPRINT,
    compose_message,
    snapshot_baseline,
    value_fingerprint,
)
from app.agent.prompts.definition_providers import TURN_START, compute_values
from app.agent.prompts.scope_hint import LEFT_WORKTREE_SENTENCE, WORKTREE_SENTENCE_LEAD
from app.agent.prompts.workspace_head import LITE_TODO_REMINDER
from app.api.agent.contracts import HistoryItem, TodoSnapshotItem
from app.api.agent.definition_message import TURN_PROVIDERS, decide_turn_head, history_seen, resume_turn_content

SCOPE = "文件访问范围：完全访问。默认工作目录：D:\\proj。"
#: 旧版正文里写过工作树说明，当前已不在工作树：scope 末尾补一句。
_LEFT = f"{SCOPE}\n{LEFT_WORKTREE_SENTENCE}"


def _user(*, scope: str | None = None, legacy: bool = False) -> HistoryItem:
    state = {"v": STATE_VERSION, "keys": {"scope": value_fingerprint(scope)}} if scope else None
    return HistoryItem(type="human", role="user", content="hi", definition_state=state, legacy_worktree_note=legacy)


def test_unchanged_scope_is_not_resent():
    head, seen = decide_turn_head({"scope": SCOPE}, [_user(scope=SCOPE)], {})
    assert "scope" not in head.entries
    assert seen["scope"] == value_fingerprint(SCOPE)


def test_legacy_worktree_note_forces_scope_resend():
    """旧版把进出工作树写在正文里：之后哪怕 scope 取值相同，也要重发一次让模型对齐。"""
    head, seen = decide_turn_head({"scope": SCOPE}, [_user(scope=SCOPE, legacy=True)], {})
    assert head.entries["scope"] == _LEFT
    assert seen["scope"] == value_fingerprint(_LEFT)


def test_scope_sent_after_legacy_note_is_trusted():
    history = [_user(scope=SCOPE, legacy=True), _user(scope=_LEFT)]
    head, _ = decide_turn_head({"scope": SCOPE}, history, {})
    assert "scope" not in head.entries


def _worktree_user() -> HistoryItem:
    head = f"<definition-head>\nscope: {SCOPE}{WORKTREE_SENTENCE_LEAD}：分支 `wt`\n</definition-head>"
    return HistoryItem(type="human", role="user", content=head, definition_state=None)


def test_leaving_a_worktree_is_stated_in_scope() -> None:
    head, seen = decide_turn_head({"scope": SCOPE}, [_worktree_user()], {})
    assert head.entries["scope"] == f"{SCOPE}\n{LEFT_WORKTREE_SENTENCE}"
    again, _ = decide_turn_head(
        {"scope": SCOPE},
        [_worktree_user(), _user(scope=head.entries["scope"])],
        {},
    )
    assert "scope" not in again.entries


def test_legacy_worktree_note_also_gets_the_left_sentence() -> None:
    head, _ = decide_turn_head({"scope": SCOPE}, [_user(scope=SCOPE, legacy=True)], {})
    assert head.entries["scope"].endswith(LEFT_WORKTREE_SENTENCE)


def test_no_left_sentence_without_a_worktree_or_while_still_in_one() -> None:
    head, _ = decide_turn_head({"scope": SCOPE}, [], {})
    assert head.entries["scope"] == SCOPE
    inside = f"{SCOPE}{WORKTREE_SENTENCE_LEAD}：分支 `wt`"
    head, _ = decide_turn_head({"scope": inside}, [_worktree_user()], {})
    assert head.entries["scope"] == inside


def test_entering_a_worktree_resends_scope_once() -> None:
    inside = f"{SCOPE}{WORKTREE_SENTENCE_LEAD}：分支 `wt`"
    head, _ = decide_turn_head({"scope": inside}, [_user(scope=SCOPE)], {})
    assert head.entries["scope"] == inside
    again, _ = decide_turn_head({"scope": inside}, [_user(scope=SCOPE), _user(scope=inside)], {})
    assert "scope" not in again.entries


def test_a_key_that_went_away_is_cleared_once() -> None:
    """模型看到过的键现在为空：写一次（无），之后不再写；从没发过的空键不写。"""
    seen_focus = HistoryItem(
        type="human",
        role="user",
        content="hi",
        definition_state={"v": STATE_VERSION, "keys": {"focus": value_fingerprint("聚焦 a.py")}},
    )
    head, _ = decide_turn_head({"focus": "", "hooks": ""}, [seen_focus], {})
    assert head.entries == {"focus": None}
    assert f"focus: {CLEARED_VALUE}" in compose_message(head=head.entries, body="hi")
    after = HistoryItem(type="human", role="user", content="hi", definition_state=head.state)
    again, _ = decide_turn_head({"focus": "", "hooks": ""}, [seen_focus, after], {})
    assert again.entries == {}


def test_post_turn_splice_resends_keys_last_seen_in_the_summarized_prefix() -> None:
    """后台压缩轮后送达：前端按切点重建「摘要 + 尾部原文」。只在被摘要前缀里出现过的键要随轮初 head 重发，
    尾部里发过且未变的不重发，快照键由新周期的 system 承载（非阻断式上下文压缩设计 §4.7）。
    没做完的 todos 是重复键，尾部发过也照写。"""
    summary = HistoryItem(type="human", role="user", content=f"{SUMMARY_HANDOFF_PREFIX}\n摘要", definition_state=None)
    todos = "<todos(1/2):写测试>"
    tail_user = HistoryItem(
        type="human",
        role="user",
        content="继续",
        definition_state={
            "v": STATE_VERSION,
            "keys": {"focus": value_fingerprint("聚焦 a.py"), "todos": value_fingerprint(todos)},
        },
    )
    tail = [summary, HistoryItem(type="ai", role="assistant", content="好"), tail_user]
    values = {"scope": SCOPE, "opennow": "a.py", "focus": "聚焦 a.py", "todos": todos, "subagents": "researcher"}
    baseline = snapshot_baseline({"subagents": "researcher"})
    head, _ = decide_turn_head(values, tail, baseline)
    assert head.entries == {"scope": SCOPE, "opennow": "a.py", "todos": todos}


async def _turn(history: list[HistoryItem], todos: list[TodoSnapshotItem]) -> dict[str, str | None]:
    ctx = {"todos": todos, "harness": False, "harness_snapshot": None}
    values = await compute_values([p for p in TURN_PROVIDERS if p.key == "todos"], TURN_START, ctx)
    head, _ = decide_turn_head({"scope": SCOPE, **values}, history, {})
    history += [
        HistoryItem(type="human", role="user", content="hi", definition_state=head.state),
        HistoryItem(type="ai", role="assistant", content="好"),
    ]
    return head.entries


@pytest.mark.asyncio
async def test_todos_repeat_each_turn_until_done_then_vanish_immediately() -> None:
    history: list[HistoryItem] = []
    todos = [TodoSnapshotItem(content="读代码", status="in_progress"), TodoSnapshotItem(content="改接口")]
    first = f"<todos(1/2):读代码> {LITE_TODO_REMINDER}"
    assert await _turn(history, todos) == {"scope": SCOPE, "todos": first}
    assert await _turn(history, todos) == {"todos": first}
    todos = [TodoSnapshotItem(content="读代码", status="completed"), TodoSnapshotItem(content="改接口")]
    assert await _turn(history, todos) == {"todos": f"<todos(2/2):改接口> {LITE_TODO_REMINDER}"}
    done = [TodoSnapshotItem(content=item.content, status="completed") for item in todos]
    assert await _turn(history, done) == {}
    assert await _turn(history, done) == {}
    assert await _turn(history, done) == {}
    # 全部完成后开了新清单：又每轮都写。
    fresh = [TodoSnapshotItem(content="发版", status="in_progress")]
    assert await _turn(history, fresh) == {"todos": f"<todos(1/1):发版> {LITE_TODO_REMINDER}"}


def _resume(history, *, harness_text=None, compact_resume=False):
    head, seen = decide_turn_head({"scope": SCOPE}, history, {})
    return head, resume_turn_content(head, seen, history, {}, harness_text=harness_text, compact_resume=compact_resume)


def test_compact_resume_sends_the_head_it_records_as_seen():
    """压缩后恢复：历史只剩摘要，head 随 context_reset 发出，seen 与发出的一致。"""
    head, (content, seen) = _resume([], compact_resume=True)
    assert content is not None and "definition-head>\nscope: " in content
    assert f"context_reset: {CONTEXT_RESET_TEXT}" in content and "definition-body" not in content
    assert seen["scope"] == value_fingerprint(SCOPE)


def test_resume_without_a_message_does_not_mark_the_head_as_sent():
    """主动压缩（compact_only）不发消息：head 里的键不能记为已发。"""
    head, (content, seen) = _resume([])
    assert head.entries["scope"] == SCOPE
    assert content is None
    assert seen == history_seen([], {}) and "scope" not in seen


def test_compact_resume_with_nothing_changed_sends_nothing():
    head, (content, seen) = _resume([_user(scope=SCOPE)], compact_resume=True)
    assert not head.entries and content is None
    assert seen["scope"] == value_fingerprint(SCOPE)


def test_harness_resume_writes_head_into_the_resume_message():
    _, (content, seen) = _resume([], harness_text="从快照恢复")
    assert "scope: " in content and "harness: 从快照恢复" in content
    assert seen["scope"] == value_fingerprint(SCOPE)


def test_legacy_resume_without_definition_keeps_plain_text():
    assert resume_turn_content(None, None, [], {}, harness_text="续跑", compact_resume=False)[0].endswith("续跑")
    assert resume_turn_content(None, None, [], {}, harness_text=None, compact_resume=True) == (None, None)


@pytest.mark.asyncio
async def test_scope_sits_out_the_turn_when_the_host_has_no_scope():
    """冷启动取不到范围：scope 不进 head_values，不会把"已清空"发给模型。"""
    providers = [p for p in TURN_PROVIDERS if p.key == "scope"]
    assert await compute_values(providers, TURN_START, {"scope_snapshot": {}}) == {}
    values = await compute_values(providers, TURN_START, {"scope_snapshot": {"scope": "full"}})
    assert values["scope"]


def test_legacy_note_without_definition_state_still_marks_scope_unknown():
    head, _ = decide_turn_head({"scope": SCOPE}, [_user(legacy=True)], {})
    assert head.entries["scope"] == _LEFT
    assert history_seen([_user(legacy=True)], {})["scope"] == UNKNOWN_FINGERPRINT
