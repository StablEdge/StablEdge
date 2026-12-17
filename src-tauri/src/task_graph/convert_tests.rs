use serde_json::{json, Map, Value};

use super::*;
use crate::task_graph::codes::TASK_GRAPH_OP_UNKNOWN;
use crate::task_graph::draft::blank_graph;

fn object(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

#[test]
fn runner_keys_become_wire_keys_and_drafts_are_not_persisted() {
    let wire = runner_to_wire("llm", &object(json!({"system_prompt": "sys"}))).expect("llm");
    assert_eq!(wire.get("systemPrompt"), Some(&json!("sys")));
    assert!(!wire.contains_key("system_prompt"));
    let script =
        runner_to_wire("script", &object(json!({"sourceDraft": "print(1)"}))).expect("script");
    assert!(!script.contains_key("sourceDraft"));
}

#[test]
fn numbers_are_written_as_integers_and_blank_nullable_as_null() {
    let wire = runner_to_wire("text_input", &object(json!({"max_length": "12"}))).expect("wire");
    assert_eq!(wire.get("maxLength"), Some(&json!(12)));
    let blank = runner_to_wire("text_input", &object(json!({"max_length": ""}))).expect("wire");
    assert_eq!(blank.get("maxLength"), Some(&Value::Null));
    let delay = runner_to_wire("delay", &object(json!({"delay_sec": "abc"}))).expect("wire");
    assert_eq!(delay.get("delaySecs"), Some(&json!(5)));
}

#[test]
fn unknown_node_type_is_rejected_on_save() {
    let Err(error) = runner_to_wire("nope", &Map::new()) else {
        panic!("unknown node type should be rejected");
    };
    assert_eq!(error.code, TASK_GRAPH_OP_UNKNOWN);
}

#[test]
fn clauses_are_normalized_when_loaded() {
    let wire = object(json!({"conditions": [{"left": "a", "operator": "bogus"}]}));
    let runner = wire_to_runner("condition", &wire);
    assert_eq!(
        runner.get("conditions"),
        Some(&json!([{"left": "a", "operator": "is", "right": ""}]))
    );
    assert_eq!(runner.get("logical_operator"), Some(&json!("and")));
}

#[test]
fn blank_graph_without_layout_is_laid_out_in_one_column() {
    let (nodes, edges) = task_graph_to_flow(&blank_graph());
    assert!(edges.is_empty());
    let positions: Vec<(f64, f64)> = nodes.iter().map(|n| (n.position.x, n.position.y)).collect();
    let second_row = flow::LAYOUT_MARGIN_Y + flow::LAYOUT_ROW_HEIGHT;
    assert_eq!(
        positions,
        vec![
            (flow::LAYOUT_MARGIN_X, flow::LAYOUT_MARGIN_Y),
            (flow::LAYOUT_MARGIN_X, second_row)
        ]
    );
}

#[test]
fn flow_round_trips_through_task_graph() {
    let (mut nodes, mut edges) = task_graph_to_flow(&blank_graph());
    let config = object(json!({"content": "hi", "max_length": 3}));
    let position = FlowPosition { x: 1.0, y: 2.0 };
    nodes.push(FlowNode::fresh("t1".into(), "text_input", position, config));
    edges.push(FlowEdge::fresh("t1", "text", "end", "result", "string"));
    let graph = flow_to_task_graph(&nodes, &edges).expect("typed");
    assert_eq!(graph.edges.len(), 1);
    assert_eq!(graph.edges[0].from_port, "text");
    let (back, back_edges) = task_graph_to_flow(&graph);
    let node = back.iter().find(|n| n.id == "t1").expect("node");
    assert_eq!(node.position, position);
    assert_eq!(node.data.config.get("content"), Some(&json!("hi")));
    assert_eq!(node.data.config.get("max_length"), Some(&json!(3)));
    assert_eq!(back_edges[0].id, "t1:text->end:result");
}
