//! 专注客户端的单测：浮层状态机、专注条排版、状态合并。协议和错误文案见 `protocol_tests`。
//! 文案一律和 `t()` / `tf()` 的结果比，不写死某种语言。

use serde_json::{json, Map, Value};

use super::bar::{layout, BarText, Seg, TargetText};
use super::panel::{Action, Notice, Row};
use super::{Entry, FocusState, Panel, PanelMode, Stage};
use crate::protocol::focus::{FocusCaps, FocusStatus, PickedTarget, TerminalItem, REQUIREMENT_MAX};
use crate::text::width;

pub(super) fn caps(max_terminals: usize, max_targets: usize) -> FocusCaps {
    FocusCaps::parse(&json!({
        "terminals": true, "visual": true, "picker_window": true,
        "screens": {"available": true}, "windows": {"available": true},
        "max_terminals": max_terminals, "max_targets": max_targets,
    }))
    .expect("对象应能解析")
}

fn terminal(id: &str) -> TerminalItem {
    TerminalItem {
        shell_id: id.to_owned(),
        label: format!("pwsh {id}"),
        ..TerminalItem::default()
    }
}

fn window(key: &str) -> PickedTarget {
    PickedTarget {
        key: key.to_owned(),
        target: json!({"kind": "window", "hwnd": 1}),
        label: format!("app {key}"),
        minimized: false,
    }
}

fn panel(mode: PanelMode, n_terminals: usize, max_terminals: usize) -> Panel {
    let mut p = Panel::new(mode, &caps(max_terminals, 2), None);
    p.terminals = (0..n_terminals)
        .map(|i| terminal(&format!("t{i}")))
        .collect();
    p
}

#[test]
fn space_toggles_terminals_and_enter_moves_to_requirement() {
    let mut p = panel(PanelMode::Start, 3, 16);
    assert_eq!(p.space(), Action::None);
    assert_eq!(p.terminal_count(), 1);
    p.down();
    p.space();
    assert_eq!(p.terminal_count(), 2);
    p.space();
    assert_eq!(p.terminal_count(), 1, "再按一次取消");
    assert_eq!(p.rows().len(), 3 + 1 + 1, "终端 + 选屏幕行 + 已选");
    assert_eq!(p.enter(), Action::Confirmed);
    assert_eq!(p.stage, Stage::Requirement);
}

#[test]
fn enter_with_nothing_chosen_asks_for_targets() {
    let mut p = panel(PanelMode::Start, 1, 16);
    assert_eq!(p.enter(), Action::None);
    assert_eq!(p.notice, Some(Notice::NeedTargets));
    assert_eq!(p.stage, Stage::Select);
}

#[test]
fn terminal_cap_is_enforced() {
    let mut p = panel(PanelMode::Start, 3, 2);
    for _ in 0..3 {
        p.space();
        p.down();
    }
    assert_eq!(p.terminal_count(), 2);
    assert_eq!(p.notice, Some(Notice::TerminalLimit));
}

#[test]
fn pick_row_opens_picker_and_chosen_rows_can_be_removed() {
    let mut p = panel(PanelMode::Start, 1, 16);
    p.space();
    p.down();
    assert_eq!(p.current(), Some(Row::Pick));
    assert_eq!(p.space(), Action::Pick);
    assert_eq!(p.enter(), Action::Pick);
    p.down();
    assert_eq!(p.current(), Some(Row::Chosen(0)));
    p.remove_chosen(0);
    assert!(p.chosen.is_empty());
    assert_eq!(p.current(), Some(Row::Pick), "光标收回范围内");
}

#[test]
fn merge_pick_replaces_visual_keeps_terminals_and_trims() {
    let mut p = panel(PanelMode::Start, 1, 16);
    p.space();
    let regions: Map<String, Value> = [("window:1".to_owned(), json!({"masks": [1]}))]
        .into_iter()
        .collect();
    let dropped = p.merge_pick(vec![window("window:1"), window("window:1")], &regions);
    assert_eq!(dropped, 0, "重复的不算丢");
    assert_eq!(p.visual_count(), 1);
    assert!(matches!(
        &p.chosen[1],
        Entry::Visual {
            regions: Some(_),
            ..
        }
    ));
    let picked = vec![window("window:2"), window("window:3"), window("window:4")];
    let dropped = p.merge_pick(picked, &Map::new());
    assert_eq!(p.terminal_count(), 1, "终端不动");
    assert_eq!(p.visual_count(), 2, "上限 2");
    assert_eq!(dropped, 1);
    assert_eq!(p.notice, Some(Notice::VisualTrimmed(1)));
    assert!(!p.is_chosen("window:1"), "整组换掉");
}

fn status(watches: Value) -> FocusStatus {
    FocusStatus::parse(&json!({
        "thread_id": "th", "active": true, "started_at_ms": 0, "requirement": "",
        "watches": watches, "turns_this_hour": 0, "rate_limited_until_ms": null,
    }))
    .expect("状态应能解析")
}

#[test]
fn add_mode_skips_watched_and_counts_them_against_caps() {
    let s = status(json!([
        {"watch_id": "w1", "key": "terminal:t0", "kind": "terminal", "label": "a", "state": "watching"},
        {"watch_id": "w2", "key": "window:9", "kind": "window", "label": "b", "state": "watching"},
    ]));
    let mut p = Panel::new(PanelMode::Add, &caps(2, 2), Some(&s));
    p.terminals = vec![terminal("t0"), terminal("t1"), terminal("t2")];
    p.space();
    assert_eq!(p.notice, Some(Notice::AlreadyWatched));
    p.down();
    p.space();
    p.down();
    p.space();
    assert_eq!(p.terminal_count(), 1, "已在盯 1 个，上限 2");
    assert_eq!(p.notice, Some(Notice::TerminalLimit));
    let dropped = p.merge_pick(
        vec![window("window:9"), window("window:5"), window("window:6")],
        &Map::new(),
    );
    assert_eq!(p.visual_count(), 1, "已在盯的跳过，余量 1");
    assert_eq!(dropped, 1);
    assert_eq!(p.enter(), Action::Confirmed);
    assert_eq!(p.stage, Stage::Select, "追加时不写工作要求");
}

#[test]
fn requirement_is_capped() {
    let mut p = panel(PanelMode::Start, 0, 16);
    assert!(!p.type_requirement("ab\r\nc"));
    assert_eq!(p.requirement_len(), 4);
    let long = "字".repeat(REQUIREMENT_MAX);
    assert!(p.type_requirement(&long));
    assert_eq!(p.requirement_len(), REQUIREMENT_MAX);
    assert_eq!(p.notice, Some(Notice::TooLong));
}

fn bar(targets: &[&str], hint: &str) -> BarText {
    BarText {
        badge: "FOCUS".into(),
        since: "since 10:00".into(),
        rate: None,
        targets: targets
            .iter()
            .map(|l| TargetText {
                label: (*l).to_owned(),
                ..TargetText::default()
            })
            .collect(),
        hint: hint.into(),
    }
}

fn total(parts: &[super::bar::Part], hint: &Option<super::bar::Part>) -> usize {
    parts.iter().map(|p| width(&p.text)).sum::<usize>()
        + hint.as_ref().map_or(0, |h| width(&h.text))
}

#[test]
fn bar_fits_everything_when_wide() {
    let text = bar(&["alpha", "beta"], "Esc to end");
    let (left, hint) = layout(&text, 120);
    assert!(hint.is_some());
    assert_eq!(left.iter().filter(|p| p.seg == Seg::Target).count(), 2);
    assert!(!left.iter().any(|p| p.seg == Seg::More));
}

#[test]
fn bar_drops_hint_then_collapses_targets() {
    let text = bar(
        &["alpha", "beta", "gamma", "delta"],
        "a long hint that will not fit",
    );
    for w in [30, 40, 50, 60] {
        let (left, hint) = layout(&text, w);
        assert!(total(&left, &hint) <= w, "宽 {w}");
        let shown = left.iter().filter(|p| p.seg == Seg::Target).count();
        if shown < 4 {
            let more = left
                .iter()
                .find(|p| p.seg == Seg::More)
                .map(|p| p.text.clone());
            assert_eq!(more, Some(format!("+{}", 4 - shown)), "宽 {w}");
        }
    }
    let (_, hint) = layout(&text, 40);
    assert!(hint.is_none(), "窄时先丢提示");
}

#[test]
fn bar_truncates_first_label_by_display_width() {
    let text = bar(&["很长很长很长很长很长很长的窗口标题", "b"], "");
    let (left, hint) = layout(&text, 40);
    assert!(total(&left, &hint) <= 40);
    let first = left
        .iter()
        .find(|p| p.seg == Seg::Target)
        .expect("第一个目标截短后仍显示");
    assert!(first.text.ends_with('…'));
}

#[test]
fn apply_reports_only_newly_lost_targets() {
    let mut state = FocusState::default();
    let lost = state.apply(status(json!([
        {"watch_id": "w1", "key": "k1", "kind": "window", "label": "a", "state": "watching"},
    ])));
    assert!(lost.is_empty());
    assert!(state.is_active());
    let next = json!([{"watch_id": "w1", "key": "k1", "kind": "window", "label": "a", "state": "lost", "lost": "app_lost"}]);
    assert_eq!(state.apply(status(next.clone())).len(), 1);
    assert!(state.apply(status(next)).is_empty(), "已经报过的不再报");
    let mut done = status(json!([]));
    done.active = false;
    state.apply(done);
    assert!(!state.is_active());
    assert_eq!(state.watch(1), None);
}
