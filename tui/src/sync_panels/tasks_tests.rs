//! `/tasks` 面板：列表 → 运行记录 → 节点与日志的切换和各页要拉的数据，立即运行 / 取消发的请求，
//! 运行记录文案的翻译（键、`nodeType`、`…Key`、嵌套、`[code]`），日志截断时原样显示，App 上的入口。

use crossterm::event::KeyCode;
use serde_json::json;

use super::task_rows::{detail_len, run_text};
use super::tasks::{TasksPanel, TasksView};
use super::tests::{called, chat_app, stays, THEME};
use super::{Action, Slot, SyncOverlay};
use crate::app::Overlay;
use crate::i18n::{t, tf};
use crate::protocol::tasks as m;

fn list_panel() -> TasksPanel {
    let mut panel = TasksPanel::new();
    let list = json!({
        "tasks": [
            {"id": "t1", "name": "Daily", "enabled": true},
            {"id": "t2", "name": "", "enabled": false},
        ],
        "active": [{"run_id": "run-9", "task_id": "t2", "trigger": "manual", "started_at": 1}],
    });
    panel.fill(Slot::Tasks, Ok(list));
    panel
}

#[test]
fn list_runs_and_cancels_only_what_is_running() {
    let mut panel = list_panel();
    assert_eq!(panel.loads()[0].method, m::TASK_LIST);
    let (method, params, _) = called(panel.key(KeyCode::Char('r')));
    assert_eq!(method, m::TASK_RUN);
    assert_eq!(params, json!({"task_id": "t1"}));
    assert!(stays(panel.key(KeyCode::Char('c'))), "t1 没在跑");
    panel.key(KeyCode::Down);
    let (method, params, _) = called(panel.key(KeyCode::Char('c')));
    assert_eq!(method, m::TASK_CANCEL);
    assert_eq!(params, json!({"run_id": "run-9"}));
    let view = panel.view(THEME.glyphs());
    assert_eq!(view.rows[1].left, t("tui:tasks.untitled"));
    assert!(view.rows[1].right.contains(&t("tasks:status.running")));
    assert!(matches!(panel.key(KeyCode::Esc), Action::Close));
}

#[test]
fn run_handed_to_window_says_so() {
    let mut overlay = SyncOverlay::Tasks(list_panel());
    let started = json!({"task_id": "t1", "run_id": "run-1"});
    assert_eq!(overlay.accept(&super::Then::Reload, &started), None);
    let handed = json!({"task_id": "t1", "run_id": "run-2", "delegated": "window"});
    assert_eq!(
        overlay.accept(&super::Then::Reload, &handed),
        Some(t("tui:tasks.runDelegated"))
    );
}

#[test]
fn enter_walks_down_to_the_run_and_esc_walks_back() {
    let mut panel = list_panel();
    panel.key(KeyCode::Down);
    assert!(matches!(panel.key(KeyCode::Enter), Action::Reload));
    assert_eq!(panel.view, TasksView::Runs);
    assert_eq!(panel.loads()[0].params, json!({"task_id": "t2"}));
    let runs = json!({"runs": [
        {"runId": "run-1", "status": "failed", "trigger": "schedule", "startedAt": 1, "durationMs": 1500},
    ], "active": []});
    panel.fill(Slot::TaskRuns, Ok(runs));
    let row = &panel.view(THEME.glyphs()).rows[0];
    assert!(row.right.contains(&t("tasks:status.failed")));
    assert!(row
        .right
        .contains(&tf("tui:tasks.duration", &[("seconds", "1.5")])));
    assert!(matches!(panel.key(KeyCode::Enter), Action::Reload));
    assert_eq!(panel.view, TasksView::Logs);
    let load = &panel.loads()[0];
    assert_eq!(load.method, m::TASK_RUN_DETAIL);
    assert_eq!(load.params, json!({"task_id": "t2", "run_id": "run-1"}));
    assert!(matches!(panel.key(KeyCode::Esc), Action::Reload));
    assert_eq!(panel.view, TasksView::Runs);
    assert!(matches!(panel.key(KeyCode::Esc), Action::Reload));
    assert_eq!(panel.view, TasksView::List);
    assert_eq!(panel.cursor, 1, "回到原来那个任务");
    assert!(matches!(panel.key(KeyCode::Char('q')), Action::Close));
}

#[test]
fn run_text_follows_the_desktop_rules() {
    assert_eq!(run_text("plain words"), "plain words");
    assert_eq!(run_text("{not json"), "{not json");
    let label = t("tasks:node.code");
    let start = json!({"textKey": "engine.nodeStart", "params": {"nodeType": "code"}});
    assert_eq!(
        run_text(&start.to_string()),
        tf("tasks:engine.nodeStart", &[("label", &label)])
    );
    let limit = json!({"textKey": "engine.nodeStartWithLimit", "params": {
        "nodeType": "code", "limit": "30s", "sourceKey": "engine.limitSource.config",
    }});
    let source = t("tasks:engine.limitSource.config");
    assert_eq!(
        run_text(&limit.to_string()),
        tf(
            "tasks:engine.nodeStartWithLimit",
            &[("label", &label), ("limit", "30s"), ("source", &source)]
        )
    );
    let failed = json!({"textKey": "engine.nodeFailed", "code": "E1", "params": {
        "nodeType": "code", "seconds": 2,
        "message": {"textKey": "engine.stepUnfinished"},
    }});
    let inner = t("tasks:engine.stepUnfinished");
    let text = tf(
        "tasks:engine.nodeFailed",
        &[("label", &label), ("seconds", "2"), ("message", &inner)],
    );
    assert_eq!(run_text(&failed.to_string()), format!("[E1] {text}"));
}

#[test]
fn detail_lists_nodes_and_logs_and_keeps_cut_logs_raw() {
    let logs = json!([
        {"timestamp": 1, "level": "info", "nodeId": "n1", "message": "{\"textKey\":\"engine.nodeStart\",\"params\":{\"nodeType\":\"code\"}}"},
        {"timestamp": 2, "level": "error", "nodeId": "n1", "message": "boom"},
    ]);
    let run = json!({
        "status": "failed",
        "summary": "",
        "nodeRuns": [{"nodeId": "n1", "type": "code", "status": "failed", "summary": "x"}],
        "logs": logs.to_string(),
    });
    assert_eq!(detail_len(&run), 3);
    let mut panel = TasksPanel::new();
    panel.view = TasksView::Logs;
    panel.fill(Slot::TaskRun, Ok(json!({"run": run})));
    let rows = panel.view(THEME.glyphs()).rows;
    let label = t("tasks:node.code");
    assert!(rows.iter().any(|row| row.left == format!("{label} n1")));
    assert!(rows
        .iter()
        .any(|row| row.left == tf("tasks:engine.nodeStart", &[("label", &label)])));
    let cut = json!({"status": "running", "logs": "[{\"timestamp\":1,\"lev"});
    assert_eq!(detail_len(&cut), 1, "截断的日志整段一行");
}

#[test]
fn tasks_open_needs_the_capability() {
    let mut app = chat_app(json!([]));
    app.tasks_open();
    assert!(app.overlay.is_none());
    assert_eq!(
        app.flash.as_ref().map(|(text, _)| text.clone()),
        Some(t("tui:tasks.unavailable"))
    );
    let mut app = chat_app(json!(["task.run.headless"]));
    app.tasks_open();
    let Some(Overlay::SyncPanels(panel)) = &app.overlay else {
        panic!("panel");
    };
    let SyncOverlay::Tasks(tasks) = panel.as_ref() else {
        panic!("tasks");
    };
    assert!(tasks.error.is_some(), "没连宿主，出错写在面板顶上");
}
