//! 配置写入前的校验（`graphOpApplier.ts::validateConfigKeys` / `validateBuilderSubgraph`）。

use serde_json::{Map, Value};

use super::codes::OpResult;
use super::constants::{config_keys, node_types};
use super::messages;
use super::schema;

const KEY_NODES: &str = "nodes";
const KEY_EDGES: &str = "edges";
const KEY_TYPE: &str = "type";

/// 只许写 builderWritable 的键；带 `subgraph` 时再校验子图形状。
pub(crate) fn validate_config_keys(node_type: &str, config: &Map<String, Value>) -> OpResult<()> {
    let spec = schema::node(node_type).ok_or_else(|| messages::unknown_node_type(node_type))?;
    let unknown: Vec<String> = config
        .keys()
        .filter(|key| !spec.is_builder_writable(key))
        .cloned()
        .collect();
    if !unknown.is_empty() {
        return Err(messages::unknown_config_keys(node_type, &unknown));
    }
    match config.get(config_keys::SUBGRAPH) {
        Some(subgraph) => validate_subgraph(subgraph),
        None => Ok(()),
    }
}

fn validate_subgraph(value: &Value) -> OpResult<()> {
    let nodes = value.get(KEY_NODES).and_then(Value::as_array);
    let edges_ok = value.get(KEY_EDGES).is_some_and(Value::is_array);
    let Some(nodes) = nodes.filter(|_| edges_ok) else {
        return Err(messages::subgraph_shape());
    };
    let types: Vec<&str> = nodes
        .iter()
        .map(|node| {
            node.get(KEY_TYPE)
                .and_then(Value::as_str)
                .unwrap_or_default()
        })
        .collect();
    if !types.contains(&node_types::START) || !types.contains(&node_types::END) {
        return Err(messages::subgraph_anchors());
    }
    match types
        .iter()
        .find(|t| node_types::SUBGRAPH_FORBIDDEN.contains(*t))
    {
        Some(forbidden) => Err(messages::subgraph_forbidden(forbidden)),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obj(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap()
    }

    #[test]
    fn rejects_unknown_keys_and_bad_subgraphs() {
        assert!(validate_config_keys("llm", &obj(json!({"prompt": "x"}))).is_ok());
        let err = validate_config_keys("llm", &obj(json!({"bogus": 1}))).unwrap_err();
        assert_eq!(err.message, "节点 llm 包含未知配置字段：bogus");
        assert!(validate_config_keys("nope", &Map::new()).is_err());
        let shape = validate_config_keys("iteration", &obj(json!({"subgraph": {"nodes": []}})));
        assert_eq!(
            shape.unwrap_err().message,
            "subgraph 必须包含 nodes 与 edges 数组"
        );
        let anchors = json!({"subgraph": {"nodes": [{"type": "start"}], "edges": []}});
        assert_eq!(
            validate_config_keys("iteration", &obj(anchors))
                .unwrap_err()
                .message,
            "subgraph 必须包含 start / end"
        );
        let nested = json!({"subgraph": {"nodes": [
            {"type": "start"}, {"type": "loop"}, {"type": "end"}
        ], "edges": []}});
        assert_eq!(
            validate_config_keys("iteration", &obj(nested))
                .unwrap_err()
                .message,
            "subgraph 暂不支持 loop 节点"
        );
    }
}
