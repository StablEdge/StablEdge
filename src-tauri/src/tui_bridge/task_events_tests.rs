use super::*;
use crate::commands::task_storage::types::{TaskRunStatus, TaskTrigger, TASK_SCHEMA_VERSION};

/// 广播是进程级的，别的测试也可能在发：找到 `event` 里 `run_id` 对得上的那一条。
fn find(rx: &mut tokio::sync::broadcast::Receiver<String>, event: &str, run_id: &str) -> Value {
    loop {
        let line = rx.try_recv().expect("event delivered");
        let parsed: Value = serde_json::from_str(&line).expect("json line");
        if parsed["event"] == event && parsed["data"][fields::RUN_ID] == run_id {
            return parsed["data"].clone();
        }
    }
}

fn step(status: TaskRunStatus) -> TaskNodeRun {
    TaskNodeRun {
        node_id: "n1".into(),
        node_type: "code".into(),
        status,
        started_at: String::new(),
        finished_at: None,
        thread_ref: None,
        summary: String::new(),
        artifacts: Vec::new(),
        exit_code: None,
        stdout: None,
        stderr: None,
        truncated: None,
        seq: Some(2),
        duration_ms: None,
        outputs_preview: None,
    }
}

#[test]
fn run_changed_carries_status_and_trigger() {
    let mut rx = broadcast::subscribe();
    let record = TaskRunRecord {
        schema_version: TASK_SCHEMA_VERSION,
        run_id: "r-events-changed".into(),
        task_id: "t1".into(),
        trigger: TaskTrigger::Manual,
        status: TaskRunStatus::Running,
        started_at: String::new(),
        finished_at: None,
        summary: String::new(),
        node_runs: Vec::new(),
        logs: None,
    };
    assert!(notify_task_run_changed(&record) >= 1);
    let data = find(&mut rx, events::TASK_RUN_CHANGED, "r-events-changed");
    assert_eq!(data[fields::TASK_ID], "t1");
    assert_eq!(data[fields::STATUS], "running");
    assert_eq!(data[fields::TRIGGER], "manual");
}

#[test]
fn progress_hook_pushes_each_node_change() {
    let mut rx = broadcast::subscribe();
    let hook = progress_hook("t2", "r-events-progress");
    hook(&step(TaskRunStatus::Succeeded));
    let data = find(&mut rx, events::TASK_NODE_PROGRESS, "r-events-progress");
    assert_eq!(data[fields::TASK_ID], "t2");
    assert_eq!(data[fields::NODE_ID], "n1");
    assert_eq!(data[fields::NODE_TYPE], "code");
    assert_eq!(data[fields::STATUS], "succeeded");
    assert_eq!(data[fields::SEQ], 2);
}

#[test]
fn notify_falls_back_to_the_localized_untitled_title() {
    let mut rx = broadcast::subscribe();
    assert!(notify_task_notify("t3", "r-events-notify", "  ", "body") >= 1);
    let data = find(&mut rx, events::TASK_NOTIFY, "r-events-notify");
    assert_eq!(data[fields::TITLE], text::render(TITLE_TASK_UNTITLED, &[]));
    assert_ne!(data[fields::TITLE], TITLE_TASK_UNTITLED);
    assert_eq!(data[fields::BODY], "body");
}
