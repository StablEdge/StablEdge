use super::*;
use crate::commands::task_storage::types::{EmptyConfig, StartNodeConfig, TaskNode};
use serde_json::json;

fn edge(from: &str, from_port: &str, to: &str, to_port: &str) -> TaskEdge {
    TaskEdge {
        from: from.into(),
        from_port: from_port.into(),
        to: to.into(),
        to_port: to_port.into(),
    }
}

fn end(id: &str) -> TaskNode {
    TaskNode::End {
        id: id.into(),
        config: EmptyConfig {},
    }
}

#[test]
fn topo_order_is_fifo_from_node_order() {
    let graph = TaskGraph {
        nodes: vec![
            end("c"),
            TaskNode::Start {
                id: "a".into(),
                config: StartNodeConfig::default(),
            },
            end("b"),
        ],
        edges: vec![edge("a", "trigger", "c", "result")],
        layout: Default::default(),
    };
    assert_eq!(topo_order(&graph), vec!["a", "b", "c"]);
}

#[test]
fn multiple_edges_into_one_port_become_an_array() {
    let mut outputs = FlowOutputs::new();
    for (id, value) in [("x", 1), ("y", 2), ("z", 3)] {
        let mut out = Outputs::new();
        out.insert("v".into(), json!(value));
        outputs.insert(id.into(), out);
    }
    let edges = vec![
        edge("x", "v", "t", "inputs"),
        edge("y", "v", "t", "inputs"),
        edge("z", "v", "t", "inputs"),
        edge("x", "missing", "t", "other"),
    ];
    let inputs = resolve_inputs("t", &edges, &outputs);
    assert_eq!(
        serde_json::Value::Object(inputs),
        json!({"inputs": [1, 2, 3]})
    );
}

#[test]
fn inactive_ports_and_skipped_sources_block_edges() {
    let skipped = HashSet::from(["s".to_string()]);
    let active = HashMap::from([("c".to_string(), HashSet::from(["true".to_string()]))]);
    assert!(!edge_is_active(
        &edge("s", "o", "t", "i"),
        &skipped,
        &active
    ));
    assert!(edge_is_active(
        &edge("c", "true", "t", "i"),
        &skipped,
        &active
    ));
    assert!(!edge_is_active(
        &edge("c", "false", "t", "i"),
        &skipped,
        &active
    ));
    assert!(edge_is_active(&edge("p", "o", "t", "i"), &skipped, &active));
}
