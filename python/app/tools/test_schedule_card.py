"""定时确认卡元数据：年份 / 星期 / 「X 年后」、高频提示、固定文案、卡上改动的校验与批准证明。"""

from __future__ import annotations

from typing import Any

import pytest

from app.tools.schedule_args import ScheduleArgsError, parse_create_args
from app.tools.schedule_card import (
    HARD_EXCEPTION_NOTICE,
    KEEP_RUNNING_NOTICE,
    ScheduleCard,
    apply_edits,
    build_card,
    confirmation,
    next_run_view,
    verify_confirmation,
)
from app.tools.schedule_constants import (
    PROFILE_FULL,
    PROFILE_READ_ONLY,
    PROFILE_WORKSPACE_WRITE,
    PROFILES,
    SCHEDULE_ARGUMENT_INVALID,
    SCHEDULE_CARD_VERSION,
    SCHEDULE_DECLINED,
    SCHEDULE_EDITABLE_FIELDS,
    SCHEDULE_RULE_INVALID,
    TARGET_NEW_THREAD,
    TARGET_ORIGIN_THREAD,
    TARGETS,
    THREAD_SCHEDULE_PROMPT_MAX_CHARS,
    THREAD_SCHEDULE_TITLE_MAX_CHARS,
)

FAR_RUN = {
    "at_ms": 2_182_215_600_000,
    "year": 2039,
    "month": 3,
    "day": 1,
    "weekday": 2,
    "hour": 9,
    "minute": 0,
    "years_from_now": 13,
    "show_years_from_now": True,
}
NEAR_RUN = {**FAR_RUN, "year": 2026, "month": 11, "day": 15, "weekday": 7, "years_from_now": 0}
NEAR_RUN["show_years_from_now"] = False


def _args(**overrides: Any):
    raw = {"title": "日报", "prompt": "汇总今天的进展", "when": {"daily": "09:00"}, **overrides}
    return parse_create_args(raw)


def _preview(**overrides: Any) -> dict[str, Any]:
    return {
        "normalized_rule": {"rule_kind": "daily", "rule_expr": "09:00", "timezone": "Asia/Shanghai"},
        "next_runs": [NEAR_RUN, FAR_RUN],
        "rule_summary": {"key": "thread_schedule.rule.daily", "params": {"time": "09:00"}},
        "high_frequency": False,
        "runs_per_day": 1,
        **overrides,
    }


def test_next_run_label_has_year_weekday_and_years_from_now() -> None:
    view = next_run_view(FAR_RUN)
    assert view["label"] == "2039年3月1日 星期二 09:00（13 年后）"
    assert (view["year"], view["weekday"], view["years_from_now"], view["show_years_from_now"]) == (2039, 2, 13, True)


def test_next_run_label_without_years_hint() -> None:
    assert next_run_view(NEAR_RUN)["label"] == "2026年11月15日 星期日 09:00"


def test_next_run_view_tolerates_bad_fields() -> None:
    view = next_run_view({"weekday": 9, "year": True, "hour": "x"})
    assert view["year"] == 0 and view["hour"] == 0
    assert "星期" not in view["label"]


def test_card_carries_every_required_field() -> None:
    card = build_card(_args(), _preview())
    assert set(card) == set(ScheduleCard.__annotations__)
    assert card["card_version"] == SCHEDULE_CARD_VERSION
    assert card["prompt"] == "汇总今天的进展"
    assert card["timezone"] == "Asia/Shanghai"
    assert card["recurring"] is True
    assert [run["label"] for run in card["next_runs"]][1].endswith("（13 年后）")
    assert card["target"] == TARGET_ORIGIN_THREAD and card["target_options"] == list(TARGETS)
    assert card["permission_profile"] == PROFILE_READ_ONLY
    assert card["permission_profile_suggested"] is False
    assert card["permission_profile_options"] == list(PROFILES)
    assert card["editable_fields"] == list(SCHEDULE_EDITABLE_FIELDS)
    assert card["hard_exception_notice"] == HARD_EXCEPTION_NOTICE
    assert card["keep_running_notice"] == KEEP_RUNNING_NOTICE
    assert KEEP_RUNNING_NOTICE == "应用需保持运行，错过的会在下次启动时补跑一次（7 天内）"
    assert card["missed_max_age_days"] == 7
    assert {item["kind"] for item in card["hard_exceptions"]} >= {"knowledge_write", "memory_write"}
    assert card["frequency_notice"] == ""
    # 动作名只写标题，不再拼「登记定时任务：」（卡头标题已写，12-01）。
    assert card["action_name"] == "日报"


def test_once_rule_is_not_recurring() -> None:
    preview = _preview(normalized_rule={"rule_kind": "once", "rule_expr": "x", "timezone": "UTC"})
    card = build_card(_args(when={"in_minutes": 30}), preview)
    assert card["recurring"] is False


def test_high_frequency_notice_under_fifteen_minutes() -> None:
    preview = _preview(high_frequency=True, runs_per_day=288)
    card = build_card(_args(when={"every_minutes": 5}), preview)
    assert card["frequency_notice"] == "每天约跑 288 次"
    assert card["high_frequency"] is True and card["runs_per_day"] == 288


def test_no_frequency_notice_at_fifteen_minutes() -> None:
    card = build_card(_args(when={"every_minutes": 15}), _preview(high_frequency=False, runs_per_day=96))
    assert card["frequency_notice"] == ""


def test_suggested_profile_is_card_default() -> None:
    card = build_card(_args(permission_profile=PROFILE_FULL), _preview())
    assert card["permission_profile"] == PROFILE_FULL and card["permission_profile_suggested"] is True


def test_malformed_preview_degrades_to_empty_fields() -> None:
    card = build_card(_args(), {"next_runs": "bad", "runs_per_day": True, "high_frequency": True})
    assert card["next_runs"] == [] and card["runs_per_day"] is None and card["frequency_notice"] == ""


@pytest.mark.parametrize(
    ("overrides", "code"),
    [
        ({"title": "  "}, SCHEDULE_ARGUMENT_INVALID),
        ({"title": "x" * (THREAD_SCHEDULE_TITLE_MAX_CHARS + 1)}, SCHEDULE_ARGUMENT_INVALID),
        ({"prompt": "x" * (THREAD_SCHEDULE_PROMPT_MAX_CHARS + 1)}, SCHEDULE_ARGUMENT_INVALID),
        ({"when": {}}, SCHEDULE_RULE_INVALID),
        ({"when": {"daily": "09:00", "hourly": {"minute": 1}}}, SCHEDULE_RULE_INVALID),
        ({"when": {"cron": "* * * * *"}}, SCHEDULE_RULE_INVALID),
        ({"when": "daily"}, SCHEDULE_RULE_INVALID),
        ({"timezone": " "}, SCHEDULE_RULE_INVALID),
        ({"target": "elsewhere"}, SCHEDULE_ARGUMENT_INVALID),
        ({"permission_profile": "admin"}, SCHEDULE_ARGUMENT_INVALID),
    ],
)
def test_parse_rejects_out_of_bounds_arguments(overrides: dict[str, Any], code: str) -> None:
    with pytest.raises(ScheduleArgsError) as caught:
        _args(**overrides)
    assert caught.value.code == code


def test_parse_accepts_limits_exactly() -> None:
    args = _args(title="x" * THREAD_SCHEDULE_TITLE_MAX_CHARS, prompt="y" * THREAD_SCHEDULE_PROMPT_MAX_CHARS)
    assert len(args.title) == THREAD_SCHEDULE_TITLE_MAX_CHARS
    assert args.host_payload(target=TARGET_NEW_THREAD, permission_profile=PROFILE_FULL)["target"] == TARGET_NEW_THREAD


def test_apply_edits_and_confirmation_record_user_changes() -> None:
    args = _args(permission_profile=PROFILE_FULL)
    target, profile = apply_edits(args, {"permission_profile": PROFILE_WORKSPACE_WRITE, "target": TARGET_NEW_THREAD})
    proof = confirmation("t:schedule_create:c1", args, target, profile)
    assert proof["user_changes"] == {
        "target": {"from": TARGET_ORIGIN_THREAD, "to": TARGET_NEW_THREAD},
        "permission_profile": {"from": PROFILE_FULL, "to": PROFILE_WORKSPACE_WRITE},
    }
    assert verify_confirmation(proof, args)["permission_profile"] == PROFILE_WORKSPACE_WRITE


def test_apply_edits_without_changes_keeps_model_values() -> None:
    args = _args()
    assert apply_edits(args, {}) == (TARGET_ORIGIN_THREAD, PROFILE_READ_ONLY)
    assert confirmation("a", args, TARGET_ORIGIN_THREAD, PROFILE_READ_ONLY)["user_changes"] == {}


@pytest.mark.parametrize("edits", [{"permission_profile": "root"}, {"target": "other_thread"}])
def test_apply_edits_rejects_out_of_vocabulary(edits: dict[str, str]) -> None:
    with pytest.raises(ScheduleArgsError) as caught:
        apply_edits(_args(), edits)
    assert caught.value.code == SCHEDULE_ARGUMENT_INVALID


def test_verify_confirmation_rejects_missing_or_changed_args() -> None:
    args = _args()
    proof = confirmation("a", args, TARGET_ORIGIN_THREAD, PROFILE_READ_ONLY)
    for raw, changed in ((None, args), (proof, _args(prompt="改过的 prompt"))):
        with pytest.raises(ScheduleArgsError) as caught:
            verify_confirmation(raw, changed)
        assert caught.value.code == SCHEDULE_DECLINED


def test_verify_confirmation_rejects_tampered_profile() -> None:
    args = _args()
    proof = {**confirmation("a", args, TARGET_ORIGIN_THREAD, PROFILE_READ_ONLY), "permission_profile": "root"}
    with pytest.raises(ScheduleArgsError) as caught:
        verify_confirmation(proof, args)
    assert caught.value.code == SCHEDULE_ARGUMENT_INVALID
