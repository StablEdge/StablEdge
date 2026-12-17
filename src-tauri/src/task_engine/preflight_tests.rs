use super::*;
use serde_json::{json, Value};

/// code 节点：1b 接上以后有执行器；「没有执行器」这条路用 [`without_code`] 这张缺项的表来测。
fn code(id: &str) -> Value {
    json!({"type": "code", "id": id, "config": {"language": "javascript", "code": ""}})
}

fn definition(nodes: Vec<Value>) -> TaskDefinition {
    serde_json::from_value(json!({
        "schemaVersion": 1,
        "id": "t",
        "name": "t",
        "enabled": false,
        "schedule": null,
        "workspace": null,
        "graph": {"nodes": nodes, "edges": []},
        "createdAt": "",
        "updatedAt": "",
    }))
    .expect("definition parses")
}

/// 除 code 以外照常查正式注册表。
fn without_code(node_type: &str) -> Option<ExecFn> {
    (node_type != "code")
        .then(|| executor_for(node_type))
        .flatten()
}

fn check_without_code(def: &TaskDefinition) -> Result<(), UnsupportedNode> {
    check_graph(&def.graph, without_code)
}

#[test]
fn execution_nodes_have_executors_now() {
    assert!(preflight(&definition(vec![code("c1")])).is_ok());
}

#[test]
fn node_without_executor_is_unsupported() {
    let err = check_without_code(&definition(vec![code("c1")])).expect_err("code is left out");
    assert_eq!(err.node_id, "c1");
    assert_eq!(err.node_type, "code");
    assert_eq!(err.reason_code, TASK_ENGINE_NODE_UNSUPPORTED);
    assert_eq!(err.to_error().code, TASK_ENGINE_NODE_UNSUPPORTED);
}

#[test]
fn auto_or_empty_model_is_reported_before_the_executor() {
    for model in [json!("auto"), json!(" "), Value::Null] {
        let agent =
            json!({"type": "agent", "id": "a", "config": {"prompt": "p", "modelKey": model}});
        let err = preflight(&definition(vec![agent])).expect_err("model must be explicit");
        assert_eq!(err.reason_code, TASK_ENGINE_MODEL_REQUIRED);
    }
}

#[test]
fn media_nodes_pass_preflight_and_are_found_in_subgraphs() {
    let image = json!({"type": "image_gen", "id": "img", "config": {"outputDir": "out"}});
    let def = definition(vec![image.clone()]);
    assert!(preflight(&def).is_ok());
    assert!(graph_has_media(&def.graph));
    let nested = definition(vec![iteration("it", vec![image])]);
    assert!(graph_has_media(&nested.graph));
}

#[test]
fn subgraph_nodes_are_checked() {
    let def = definition(vec![iteration("it", vec![code("inner")])]);
    let err = check_without_code(&def).expect_err("inner code node is unsupported");
    assert_eq!(err.node_id, "inner");
    assert!(preflight(&def).is_ok());
    let native = definition(vec![iteration(
        "it",
        vec![json!({"type": "end", "id": "e"})],
    )]);
    assert!(preflight(&native).is_ok());
}

fn iteration(id: &str, inner: Vec<Value>) -> Value {
    json!({
        "type": "iteration",
        "id": id,
        "config": {
            "items": "",
            "maxIterations": 3,
            "errorStrategy": "terminate",
            "subgraph": {"nodes": inner, "edges": []},
        },
    })
}
