use super::*;
use crate::task_graph::constants::{node_types, ops};

#[test]
fn embedded_document_parses_and_covers_the_closed_set() {
    let doc = doc();
    assert!(doc.nodes.len() >= 19);
    for node_type in [node_types::START, node_types::END, node_types::SCRIPT] {
        assert!(node(node_type).is_some(), "{node_type} missing");
    }
    assert!(node("plugin:x").is_none());
    let start = node(node_types::START).unwrap();
    assert!(start.invariants.anchor && start.invariants.unique);
    assert_eq!(
        start.invariants.dynamic_outputs_from.as_deref(),
        Some("fields")
    );
    let script = node(node_types::SCRIPT).unwrap();
    let draft = script
        .fields
        .iter()
        .find(|(key, _)| key == "sourceDraft")
        .map(|(_, f)| f)
        .unwrap();
    assert!(!draft.persist && draft.builder_writable);
}

#[test]
fn operation_names_match_the_exported_document() {
    let root: Value = serde_json::from_str(SCHEMA_JSON).unwrap();
    let operations = root["operations"].as_object().unwrap();
    let expected = [
        ("SNAPSHOT", ops::SNAPSHOT),
        ("ADD_NODE", ops::ADD_NODE),
        ("REMOVE_NODE", ops::REMOVE_NODE),
        ("UPDATE_NODE_CONFIG", ops::UPDATE_NODE_CONFIG),
        ("CONNECT", ops::CONNECT),
        ("DISCONNECT", ops::DISCONNECT),
        ("SET_TASK_META", ops::SET_TASK_META),
        ("RUN_TASK", ops::RUN_TASK),
        ("RUN_RESULT", ops::RUN_RESULT),
        ("TASK_LIST", ops::TASK_LIST),
        ("TASK_NEW", ops::TASK_NEW),
        ("TASK_OPEN", ops::TASK_OPEN),
    ];
    assert_eq!(operations.len(), expected.len());
    for (name, value) in expected {
        assert_eq!(operations[name], value, "{name}");
    }
}

#[test]
fn default_config_keeps_field_order() {
    let llm = node("llm").unwrap();
    let keys: Vec<String> = llm.default_config().keys().cloned().collect();
    let declared: Vec<String> = llm.fields.iter().map(|(k, _)| k.clone()).collect();
    assert_eq!(keys, declared);
    assert!(llm.is_builder_writable("prompt"));
    assert!(!llm.is_builder_writable("nope"));
}
