use std::sync::Arc;

use serde_json::{json, Value};

use super::basic::truncate_utf16;
use crate::commands::task_storage::types::{TaskGraph, TaskRunStatus};
use crate::task_engine::active::CancelToken;
use crate::task_engine::executor::{run_flow, FlowResult, RunEnv};
use crate::task_engine::registry::{executor_for, Outputs};

struct Ran {
    flow: FlowResult,
    steps: Vec<(String, TaskRunStatus, String)>,
}

async fn run(graph: Value, start_inputs: Value) -> Ran {
    let graph: TaskGraph = serde_json::from_value(graph).expect("graph parses");
    let Value::Object(start_inputs) = start_inputs else {
        panic!("start inputs must be an object");
    };
    let env = RunEnv::new(Arc::new(CancelToken::default()), None);
    let flow = run_flow(&env, &graph, String::new(), start_inputs).await;
    let steps = env
        .into_trace()
        .steps()
        .iter()
        .map(|s| (s.node_id.clone(), s.status, s.summary.clone()))
        .collect();
    Ran { flow, steps }
}

fn output(ran: &Ran, node: &str, port: &str) -> Value {
    ran.flow
        .outputs
        .get(node)
        .and_then(|out| out.get(port))
        .cloned()
        .unwrap_or(Value::Null)
}

fn code_node(id: &str) -> Value {
    json!({"type": "code", "id": id, "config": {"language": "javascript", "code": ""}})
}

#[test]
fn every_native_type_has_an_executor() {
    for node_type in [
        "start",
        "end",
        "text_input",
        "delay",
        "template",
        "variable_aggregator",
        "condition",
        "iteration",
        "loop",
        "image_gen",
        "video_gen",
        "human_review",
        "code",
        "script",
        "http_request",
        "remote",
        "notify",
        "agent",
        "llm",
    ] {
        assert!(executor_for(node_type).is_some(), "{node_type}");
    }
    assert!(executor_for("no_such_node").is_none());
}

#[test]
fn truncation_counts_utf16_units() {
    assert_eq!(truncate_utf16("abcdef".into(), 3), "abc");
    assert_eq!(truncate_utf16("a😀b".into(), 2), "a");
    assert_eq!(truncate_utf16("ab".into(), 5), "ab");
}

#[tokio::test]
async fn start_overrides_beat_defaults_and_numbers_stay_integers() {
    let fields = json!([
        {"id": "n", "label": "N", "type": "number", "defaultValue": 5.0},
        {"id": "name", "label": "Name", "type": "text", "defaultValue": "x"},
        {"id": "blank", "label": "B", "type": "text"},
    ]);
    let graph = json!({
        "nodes": [{"type": "start", "id": "s", "config": {"fields": fields}}],
        "edges": [],
    });
    let ran = run(graph, json!({"name": "Ada", "extra": 1})).await;
    let mut expected = Outputs::new();
    for (k, v) in [
        ("name", json!("Ada")),
        ("extra", json!(1)),
        ("trigger", json!(true)),
        ("n", json!(5)),
        ("blank", json!("")),
    ] {
        expected.insert(k.into(), v);
    }
    assert_eq!(ran.flow.outputs.get("s"), Some(&expected));
}

#[tokio::test]
async fn iteration_continue_records_null_for_failed_rounds() {
    let graph = json!({
        "nodes": [
            {"type": "iteration", "id": "it", "config": {
                "items": "", "maxIterations": 5, "errorStrategy": "continue",
                "subgraph": {"nodes": [code_node("bad")], "edges": []},
            }},
            {"type": "start", "id": "s"},
        ],
        "edges": [{"from": "s", "fromPort": "items", "to": "it", "toPort": "items"}],
    });
    let ran = run(graph, json!({"items": ["a", "b"]})).await;
    assert_eq!(output(&ran, "it", "results"), json!([null, null]));
    assert_eq!(output(&ran, "it", "count"), json!(2));
    let ids: Vec<&str> = ran.steps.iter().map(|s| s.0.as_str()).collect();
    assert_eq!(ids, vec!["s", "it", "it/0/bad", "it/1/bad"]);
}

#[tokio::test]
async fn loop_failure_names_the_round_and_node() {
    let graph = json!({
        "nodes": [{"type": "loop", "id": "lp", "config": {
            "maxLoops": 3,
            "subgraph": {"nodes": [code_node("bad")], "edges": []},
        }}],
        "edges": [],
    });
    let ran = run(graph, json!({})).await;
    assert_eq!(ran.flow.failed_node_id.as_deref(), Some("lp"));
    let lp = ran.steps.iter().find(|s| s.0 == "lp").expect("loop step");
    assert!(lp.1 == TaskRunStatus::Failed);
    assert!(lp.2.contains("hostRun.loopFailed"), "{}", lp.2);
    assert!(lp.2.contains(r#""index":1"#) && lp.2.contains(r#""node":"bad""#));
}

#[tokio::test]
async fn iteration_rejects_non_arrays_and_too_many_items() {
    let iteration = |items: &str, max: u32| {
        json!({"nodes": [{"type": "iteration", "id": "it", "config": {
            "items": items, "maxIterations": max, "errorStrategy": "terminate",
            "subgraph": {"nodes": [], "edges": []},
        }}], "edges": []})
    };
    let ran = run(iteration("abc", 5), json!({})).await;
    assert!(ran.steps[0].2.contains("hostRun.iterationNotArray"));
    let graph = json!({
        "nodes": [
            {"type": "start", "id": "s"},
            iteration("{{s.items}}", 1)["nodes"][0].clone(),
        ],
        "edges": [{"from": "s", "fromPort": "trigger", "to": "it", "toPort": "trigger"}],
    });
    let ran = run(graph, json!({"items": [1, 2]})).await;
    let it = ran
        .steps
        .iter()
        .find(|s| s.0 == "it")
        .expect("iteration step");
    assert!(it.2.contains("hostRun.iterationTooMany"), "{}", it.2);
}

#[tokio::test]
async fn aggregator_strategies() {
    let graph = |strategy: &str| {
        json!({
            "nodes": [
                {"type": "text_input", "id": "a", "config": {"content": "x"}},
                {"type": "text_input", "id": "b", "config": {"content": "y"}},
                {"type": "variable_aggregator", "id": "g", "config": {"strategy": strategy}},
            ],
            "edges": [
                {"from": "a", "fromPort": "text", "to": "g", "toPort": "inputs"},
                {"from": "b", "fromPort": "text", "to": "g", "toPort": "inputs"},
            ],
        })
    };
    let join = run(graph("join"), json!({})).await;
    assert_eq!(output(&join, "g", "output"), json!("x\ny"));
    let list = run(graph("list"), json!({})).await;
    assert_eq!(output(&list, "g", "output"), json!(["x", "y"]));
    let first = run(graph("first"), json!({})).await;
    assert_eq!(output(&first, "g", "output"), json!("x"));
}
