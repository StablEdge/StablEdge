use super::*;
use crate::task_engine::codes::TASK_ENGINE_NODE_UNSUPPORTED;
use chrono::TimeZone;
use serde_json::{json, Value};

fn point(task_id: &str, missed: bool) -> Fired {
    Fired {
        task_id: task_id.to_string(),
        task_name: format!("name-{task_id}"),
        due: Utc.with_ymd_and_hms(2026, 11, 30, 8, 0, 0).unwrap(),
        missed,
    }
}

fn load(active: &[&str], total: usize) -> Load {
    Load {
        active_tasks: active.iter().map(|id| id.to_string()).collect(),
        active_total: total,
    }
}

fn definition(nodes: Vec<Value>) -> TaskDefinition {
    serde_json::from_value(json!({
        "schemaVersion": 1,
        "id": "t",
        "name": "t",
        "enabled": true,
        "schedule": null,
        "workspace": null,
        "graph": {"nodes": nodes, "edges": []},
        "createdAt": "",
        "updatedAt": "",
    }))
    .expect("definition parses")
}

#[test]
fn gates_run_in_order_missed_active_capacity() {
    let full = crate::task_sched::constants::MAX_GLOBAL_ACTIVE_RUNS;
    assert_eq!(
        gate(&point("t1", true), &load(&["t1"], full)),
        Some(keys::SKIP_MISSED)
    );
    assert_eq!(
        gate(&point("t1", false), &load(&["t1"], full)),
        Some(keys::SKIP_ACTIVE_RUN)
    );
    assert_eq!(
        gate(&point("t1", false), &load(&["t2"], full)),
        Some(keys::SKIP_CAPACITY)
    );
    assert_eq!(gate(&point("t1", false), &load(&["t2"], full - 1)), None);
}

#[test]
fn started_runs_count_against_later_points_in_the_same_tick() {
    let mut current = load(&[], 0);
    current.started("t1");
    assert_eq!(
        gate(&point("t1", false), &current),
        Some(keys::SKIP_ACTIVE_RUN)
    );
    assert_eq!(current.active_total, 1);
}

#[test]
fn native_graph_runs_on_the_host() {
    let def = definition(vec![json!({"type": "end", "id": "e"})]);
    assert!(matches!(judge(def), DueDecision::Run(_)));
}

#[test]
fn execution_nodes_run_on_the_host() {
    let code =
        json!({"type": "code", "id": "c1", "config": {"language": "javascript", "code": ""}});
    assert!(matches!(judge(definition(vec![code])), DueDecision::Run(_)));
}

/// 1b 接上全部执行节点后，正式注册表里已没有跑不了的节点类型；`NEEDS_GUI` 的文案照预检结果拼。
#[test]
fn unsupported_node_needs_gui_with_node_info() {
    let node = crate::task_engine::codes::UnsupportedNode {
        node_id: "c1".into(),
        node_type: "code".into(),
        reason_code: TASK_ENGINE_NODE_UNSUPPORTED,
    };
    let reason: Value = serde_json::from_str(&needs_gui_reason(&node)).expect("coded summary");
    assert_eq!(reason["textKey"], keys::SKIP_NEEDS_GUI);
    assert_eq!(reason["params"][params::NODE], "c1");
    assert_eq!(reason["params"][params::NODE_TYPE], "code");
    assert_eq!(reason["code"], NEEDS_GUI_CODE);
}

#[test]
fn unattended_validation_failure_is_an_invalid_config_skip() {
    let review = json!({"type": "human_review", "id": "h1", "config": {}});
    let DueDecision::Skip(reason) = judge(definition(vec![review])) else {
        panic!("human_review is rejected for scheduled runs");
    };
    let reason: Value = serde_json::from_str(&reason).expect("coded summary");
    assert_eq!(reason["textKey"], keys::SKIP_INVALID_CONFIG);
    assert!(reason["params"][params::DETAIL]
        .as_str()
        .is_some_and(|detail| detail.contains("h1")));
}

#[test]
fn task_due_wire_carries_trigger_and_start_inputs() {
    let mut start_inputs = Map::new();
    start_inputs.insert("topic".to_string(), json!("q4"));
    let manual = TaskDuePayload {
        task_id: "t1".to_string(),
        run_id: "r1".to_string(),
        trigger: TaskTrigger::Manual,
        start_inputs,
    };
    let wire = serde_json::to_value(&manual).expect("payload serializes");
    assert_eq!(wire["trigger"], "manual");
    assert_eq!(wire["start_inputs"]["topic"], "q4");
    let scheduled = TaskDuePayload {
        trigger: TaskTrigger::Schedule,
        start_inputs: Map::new(),
        ..manual
    };
    let wire = serde_json::to_value(&scheduled).expect("payload serializes");
    assert_eq!(wire["trigger"], "schedule");
    assert_eq!(wire["start_inputs"], json!({}));
}
