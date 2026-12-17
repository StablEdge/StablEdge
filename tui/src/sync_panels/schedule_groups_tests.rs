//! `/schedule`、`/secret-groups` 面板（方案 C t1e）：范围、暂停 / 取消 / 删除（先确认）、运行记录
//! 标已读与翻页、规则描述、分组改名 / 解散 / 移动；App 上的打开入口（老宿主只提示、没连接时
//! 出错写在面板顶上）。共用的夹具在 [`super::tests`]。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{json, Value};

use super::schedule::{SchedulePanel, ScheduleView};
use super::schedule_rows::rule_text;
use super::secret_groups::{GroupItem, SecretGroupsPanel};
use super::tests::{called, chat_app, stays, THEME};
use super::{Action, Slot, SyncOverlay};
use crate::app::Overlay;
use crate::i18n::{t, tf};
use crate::protocol::sync as m;

fn schedule_panel() -> SchedulePanel {
    let mut panel = SchedulePanel::new(Some("thread-1".to_owned()));
    let items = json!({"items": [
        {"id": "s1", "status": "active", "title": "T"},
        {"id": "s2", "status": "cancelled", "title": ""},
    ]});
    panel.fill(Slot::Schedules, Ok(items));
    panel
}

#[test]
fn schedule_scope_starts_at_the_thread() {
    let mut panel = schedule_panel();
    assert_eq!(panel.loads()[0].params["thread_id"], "thread-1");
    assert!(matches!(panel.key(KeyCode::Tab), Action::Reload));
    assert!(panel.loads()[0].params.get("thread_id").is_none());
    let mut global = SchedulePanel::new(None);
    assert!(global.all);
    assert!(stays(global.key(KeyCode::Tab)), "没有对话时只有全部");
}

#[test]
fn schedule_pause_cancel_and_delete() {
    let mut panel = schedule_panel();
    let (method, params, _) = called(panel.key(KeyCode::Char('p')));
    assert_eq!(method, m::SCHEDULES_SET_PAUSED);
    assert_eq!(params, json!({"id": "s1", "paused": true}));
    let (method, _, _) = called(panel.key(KeyCode::Char('c')));
    assert_eq!(method, m::SCHEDULES_CANCEL);
    panel.key(KeyCode::Down);
    assert!(stays(panel.key(KeyCode::Char('p'))), "已取消的不能暂停");
    assert!(stays(panel.key(KeyCode::Char('d'))));
    let footer = panel.confirm.as_ref().unwrap().footer();
    let untitled = t("tui:schedule.untitled");
    assert_eq!(
        footer[0].0,
        tf("tui:schedule.confirmDelete", &[("title", &untitled)])
    );
    let (method, params, _) = called(panel.key(KeyCode::Char('y')));
    assert_eq!(method, m::SCHEDULES_DELETE);
    assert_eq!(params, json!({"id": "s2", "confirm": true}));
}

#[test]
fn schedule_runs_mark_read_and_page() {
    let mut panel = schedule_panel();
    assert!(matches!(panel.key(KeyCode::Char('l')), Action::Reload));
    assert_eq!(panel.view, ScheduleView::Runs);
    let runs = json!({"items": [
        {"id": "r1", "status": "succeeded", "unread": true},
        {"id": "r2", "status": "failed", "unread": false},
    ], "unread_total": 1, "next_before": 5});
    panel.fill(Slot::Runs, Ok(runs));
    let (method, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::SCHEDULES_MARK_READ);
    assert_eq!(params, json!({"run_ids": ["r1"]}));
    let (_, params, _) = called(panel.key(KeyCode::Char('a')));
    assert_eq!(params, json!({"run_ids": []}));
    panel.key(KeyCode::Down);
    assert!(stays(panel.key(KeyCode::Enter)), "已读的不再标");
    assert!(matches!(panel.key(KeyCode::Char('n')), Action::Reload));
    assert_eq!(panel.loads()[0].params["before"], 5);
    assert!(matches!(panel.key(KeyCode::Esc), Action::Reload));
    assert_eq!(panel.view, ScheduleView::List);
}

#[test]
fn rule_text_maps_host_keys() {
    let daily = json!({"key": "thread_schedule.rule.daily", "params": {"time": "09:00"}});
    assert_eq!(
        rule_text(&daily),
        tf("tui:schedule.rule.daily", &[("time", "09:00")])
    );
    let weekly =
        json!({"key": "thread_schedule.rule.weekly", "params": {"days": "1,3", "time": "09:00"}});
    let names = t("tui:schedule.weekdays");
    let names: Vec<&str> = names.split('|').collect();
    let days = format!("{}{}{}", names[0], t("tui:schedule.weekdaySep"), names[2]);
    assert_eq!(
        rule_text(&weekly),
        tf(
            "tui:schedule.rule.weekly",
            &[("days", &days), ("time", "09:00")]
        )
    );
    let unknown = t("tui:schedule.rule.unknown");
    assert_ne!(unknown, "tui:schedule.rule.unknown", "语言包里有这个键");
    assert_eq!(
        rule_text(&json!({"key": "thread_schedule.rule.lunar"})),
        unknown
    );
    assert_eq!(rule_text(&Value::Null), unknown);
}

fn groups_panel() -> SecretGroupsPanel {
    let mut panel = SecretGroupsPanel::new();
    let entries = json!({"items": [
        {"name": "A", "group": "G", "group_id": "g1", "available": true},
        {"name": "B", "group": null, "group_id": null, "available": false},
    ]});
    panel.fill(Ok(entries));
    panel
}

#[test]
fn groups_list_members_under_their_group_and_ungrouped_last() {
    let panel = groups_panel();
    let group = GroupItem::Group {
        id: "g1".to_owned(),
        name: "G".to_owned(),
    };
    assert_eq!(
        panel.items(),
        [group, GroupItem::Entry(0), GroupItem::Entry(1)]
    );
    let view = panel.view(THEME.glyphs());
    assert!(view.rows.iter().any(|row| row.heading));
    assert_eq!(view.cursor, Some(0));
}

#[test]
fn group_rename_and_dissolve() {
    let mut panel = groups_panel();
    panel.key(KeyCode::Char('r'));
    panel.key(KeyCode::Backspace);
    panel.key(KeyCode::Char('H'));
    let (method, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::SECRET_GROUP_RENAME);
    assert_eq!(params, json!({"group_id": "g1", "name": "H"}));
    panel.key(KeyCode::Char('d'));
    let (method, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::SECRET_GROUP_DISSOLVE);
    assert_eq!(params, json!({"group_id": "g1", "confirm": true}));
}

#[test]
fn group_move_takes_marked_names_and_a_group_name() {
    let mut panel = groups_panel();
    panel.key(KeyCode::Down);
    panel.key(KeyCode::Char(' '));
    panel.key(KeyCode::Down);
    panel.key(KeyCode::Char(' '));
    panel.key(KeyCode::Char('m'));
    for c in "New".chars() {
        panel.key(KeyCode::Char(c));
    }
    let (method, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::SECRET_GROUP_MOVE);
    assert_eq!(params, json!({"names": ["A", "B"], "group": "New"}));
    assert!(panel.marked.is_empty());
    panel.key(KeyCode::Char('m'));
    let (_, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(params, json!({"names": ["B"]}), "留空移到未分组");
}

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

#[test]
fn opening_without_a_connection_shows_the_error_in_the_panel() {
    let mut app = chat_app(json!(["issue_sync.manage"]));
    app.sync_open();
    let Some(Overlay::SyncPanels(panel)) = app.overlay.take() else {
        panic!("panel");
    };
    let SyncOverlay::Sync(sync) = panel.as_ref() else {
        panic!("sync");
    };
    assert_eq!(sync.error, Some(t("tui:common.notConnected")));
    // F5 重拉照样失败：面板留着，出错还在顶上。
    app.sync_panels_key(panel, key(KeyCode::F(5)));
    let Some(Overlay::SyncPanels(panel)) = app.overlay.take() else {
        panic!("panel kept");
    };
    assert!(panel.view(THEME.glyphs()).banner.is_some());
    app.sync_panels_key(panel, key(KeyCode::Esc));
    assert!(app.overlay.is_none());
}

#[test]
fn old_hosts_only_get_a_flash() {
    let mut app = chat_app(json!([]));
    app.host = crate::protocol::host_info::HostInfo::parse(&json!({}));
    app.sync_open();
    assert_eq!(
        app.flash.as_ref().map(|(text, _)| text.clone()),
        Some(t("tui:sync.unavailable"))
    );
    app.schedule_open();
    app.secret_groups_open();
    assert!(app.overlay.is_none());
    assert_eq!(
        app.flash.as_ref().map(|(text, _)| text.clone()),
        Some(t("tui:secret.group.unavailable"))
    );
}

#[test]
fn schedule_opens_on_the_whole_list_outside_a_thread() {
    let mut app = chat_app(json!(["schedules.manage"]));
    app.schedule_open();
    let Some(Overlay::SyncPanels(panel)) = &app.overlay else {
        panic!("panel");
    };
    let SyncOverlay::Schedule(schedule) = panel.as_ref() else {
        panic!("schedule");
    };
    assert!(schedule.all);
    assert!(schedule.error.is_some());
}
