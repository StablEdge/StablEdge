//! 内置任务模板（`src/features/task/templates/builtin/*.json`）在 Rust 侧的校验对拍。
//!
//! 前端实例化后交给 `task_save`，这里用同一份 JSON 按示例参数替换占位符，
//! 确认反序列化成 `TaskGraph` 后能过结构校验与无人值守校验——模板若与 wire
//! 形状漂移（字段改名、枚举值不认）会在这里先失败，而不是在用户点「启用」时。

use super::types::*;
use super::validate::*;
use serde_json::{json, Value};

const BUILTIN_TEMPLATES: [(&str, &str); 3] = [
    (
        "daily-reminder",
        include_str!("../../../../src/features/task/templates/builtin/daily-reminder.json"),
    ),
    (
        "monthly-bill-reminder",
        include_str!("../../../../src/features/task/templates/builtin/monthly-bill-reminder.json"),
    ),
    (
        "price-monitor",
        include_str!("../../../../src/features/task/templates/builtin/price-monitor.json"),
    ),
];

const SAMPLE_URL: &str = "https://example.com/api/price";
const SAMPLE_TEXT: &str = "sample";
const SAMPLE_NUMBER: &str = "1";
const SAMPLE_TIME: &str = "09:00";
const TOKEN_COST_NONE: &str = "none";
const TOKEN_CONSUMING_TYPES: [&str; 2] = ["llm", "agent"];
const NOTIFY_TARGET_TYPE: &str = "notifyTarget";

fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

/// 参数示例值：(原始值, `$text` 展示值)。
fn sample_value(param: &Value) -> (String, String) {
    let kind = str_field(param, "type").unwrap_or_default();
    let default = str_field(param, "default").map(str::to_owned);
    let raw = match kind {
        "url" => SAMPLE_URL.to_owned(),
        "time" => default.unwrap_or_else(|| SAMPLE_TIME.to_owned()),
        "integer" | "number" => default.unwrap_or_else(|| SAMPLE_NUMBER.to_owned()),
        "enum" => default.unwrap_or_else(|| {
            param["options"][0]["value"]
                .as_str()
                .unwrap_or_default()
                .to_owned()
        }),
        _ => default.unwrap_or_else(|| SAMPLE_TEXT.to_owned()),
    };
    let display = param["options"]
        .as_array()
        .and_then(|options| {
            options
                .iter()
                .find(|option| str_field(option, "value") == Some(raw.as_str()))
        })
        .and_then(|option| str_field(option, "display"))
        .map(str::to_owned)
        .unwrap_or_else(|| raw.clone());
    (raw, display)
}

fn instantiate(template: &Value) -> Value {
    let mut text = serde_json::to_string(&template["graph"]).expect("graph serializes");
    for param in template["params"].as_array().expect("params array") {
        if str_field(param, "type") == Some(NOTIFY_TARGET_TYPE) {
            continue;
        }
        let id = str_field(param, "id").expect("param id");
        let (raw, display) = sample_value(param);
        // 先在 JSON 文本里做替换，所以替换值本身要按 JSON 字符串内容转义。
        let escape = |s: &str| {
            let quoted = serde_json::to_string(s).expect("string serializes");
            quoted[1..quoted.len() - 1].to_owned()
        };
        let json_literal = serde_json::to_string(&raw).expect("string serializes");
        text = text
            .replace(&format!("$json[{id}]"), &escape(&json_literal))
            .replace(&format!("$text[{id}]"), &escape(&display))
            .replace(&format!("$[{id}]"), &escape(&raw));
    }
    serde_json::from_str(&text).expect("instantiated graph is json")
}

fn swap_notify_to_remote(graph: &mut Value, node_id: &str) {
    for node in graph["nodes"].as_array_mut().expect("nodes array") {
        if str_field(node, "id") == Some(node_id) {
            *node = json!({
                "type": "remote",
                "id": node_id,
                "config": {
                    "provider": "lark",
                    "accountId": "acc",
                    "peerId": "peer",
                    "body": SAMPLE_TEXT
                }
            });
        }
    }
}

fn assert_graph_valid(name: &str, graph: Value) {
    let raw = graph.to_string();
    assert!(!raw.contains("$["), "{name}: 残留占位符");
    assert!(!raw.contains("$json["), "{name}: 残留占位符");
    assert!(!raw.contains("$text["), "{name}: 残留占位符");
    let graph: TaskGraph = serde_json::from_value(graph)
        .unwrap_or_else(|err| panic!("{name}: 反序列化 TaskGraph 失败: {err}"));
    validate_graph_structure(&graph).unwrap_or_else(|err| panic!("{name}: 结构校验失败: {err}"));
    validate_unattended(&graph).unwrap_or_else(|err| panic!("{name}: 无人值守校验失败: {err}"));
    for node in &graph.nodes {
        assert!(
            !TOKEN_CONSUMING_TYPES.contains(&node.node_type()),
            "{name}: 不消耗 token 的模板不得含 {}",
            node.node_type()
        );
    }
}

#[test]
fn builtin_templates_validate_with_local_notify() {
    for (name, source) in BUILTIN_TEMPLATES {
        let template: Value = serde_json::from_str(source).expect("template json");
        assert_eq!(str_field(&template, "id"), Some(name));
        assert_eq!(str_field(&template, "tokenCost"), Some(TOKEN_COST_NONE));
        assert_graph_valid(name, instantiate(&template));
    }
}

#[test]
fn builtin_templates_validate_with_remote_channel() {
    for (name, source) in BUILTIN_TEMPLATES {
        let template: Value = serde_json::from_str(source).expect("template json");
        let mut graph = instantiate(&template);
        for param in template["params"].as_array().expect("params array") {
            if str_field(param, "type") == Some(NOTIFY_TARGET_TYPE) {
                swap_notify_to_remote(&mut graph, str_field(param, "nodeId").expect("nodeId"));
            }
        }
        assert!(graph.to_string().contains("\"remote\""), "{name}: 未替换");
        assert_graph_valid(name, graph);
    }
}
