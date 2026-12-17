//! 任务档的改图逐行显示：宿主每执行一次模型的改图操作推一条 `task.graph_changed`，
//! 这里把它译成转写里的一行（图形版是画布实时变化，终端没有画布）。

use serde_json::{Map, Value};

use crate::app::App;
use crate::i18n::{t, tf};
use crate::protocol::task_draft::{fields, params, KNOWN_OPERATIONS};

const OP_KEY_PREFIX: &str = "tui:taskmode.op.";
const UNKNOWN_KEY: &str = "tui:taskmode.op.unknown";
const FAILED_KEY: &str = "tui:taskmode.failed";
const BLANK_KEY: &str = "tui:taskmode.blank";
/// 失败文案里的操作名占位符。
const OPERATION_PARAM: &str = "operation";

/// 推送里的一个参数转成文字：字符串照用，数字 / 布尔取字面，别的（对象、数组、空）当缺。
fn param_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) if !text.trim().is_empty() => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

/// 一条推送对应的那一行：成功是 `(false, 文案)`，失败是 `(true, 文案)`（调用方按警告显示）。
pub(crate) fn line(data: &Value) -> (bool, String) {
    let operation = data
        .get(fields::OPERATION)
        .and_then(Value::as_str)
        .unwrap_or_default();
    let success = data.get(fields::SUCCESS).and_then(Value::as_bool) == Some(true);
    let empty = Map::new();
    let given = data
        .get(fields::PARAMS)
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let blank = t(BLANK_KEY);
    let mut values: Vec<(&str, String)> = params::ALL
        .iter()
        .map(|name| {
            let text = given.get(*name).and_then(param_text);
            (*name, text.unwrap_or_else(|| blank.clone()))
        })
        .collect();
    values.push((OPERATION_PARAM, operation.to_owned()));
    let pairs: Vec<(&str, &str)> = values
        .iter()
        .map(|(name, value)| (*name, value.as_str()))
        .collect();
    if !success {
        return (true, tf(FAILED_KEY, &pairs));
    }
    let key = if KNOWN_OPERATIONS.contains(&operation) {
        format!("{OP_KEY_PREFIX}{operation}")
    } else {
        UNKNOWN_KEY.to_owned()
    };
    (false, tf(&key, &pairs))
}

impl App {
    /// 只显示当前对话的；别的对话（别的终端窗口、图形版开着的）改图不打扰这里。
    pub(crate) fn on_task_graph_changed(&mut self, data: &Value) {
        let thread_id = data
            .get(fields::THREAD_ID)
            .and_then(Value::as_str)
            .unwrap_or_default();
        if self.thread.as_ref().map(|thread| thread.id.as_str()) != Some(thread_id) {
            return;
        }
        match line(data) {
            (true, text) => self.warn(text),
            (false, text) => self.notice(text),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::line;

    #[test]
    fn known_operation_fills_its_params() {
        let data = json!({
            "operation": "graph_connect",
            "success": true,
            "params": {"from_node": "a", "from_port": "out", "to_node": "b", "to_port": "in"},
        });
        let (failed, text) = line(&data);
        assert!(!failed);
        for part in ["a", "out", "b", "in"] {
            assert!(text.contains(part), "{text}");
        }
        assert!(!text.contains("{{"), "{text}");
    }

    #[test]
    fn missing_params_render_blank_not_placeholders() {
        let data = json!({"operation": "graph_update_node_config", "success": true, "params": {}});
        let (_, text) = line(&data);
        assert!(!text.contains("{{"), "{text}");
        assert!(!text.starts_with("tui:"), "{text}");
    }

    #[test]
    fn failure_carries_error_and_code() {
        let data = json!({
            "operation": "graph_add_node",
            "success": false,
            "params": {"error": "端口不存在", "code": "TASK_GRAPH_OP_PORT_INCOMPATIBLE"},
        });
        let (failed, text) = line(&data);
        assert!(failed);
        assert!(text.contains("端口不存在"), "{text}");
        assert!(text.contains("TASK_GRAPH_OP_PORT_INCOMPATIBLE"), "{text}");
        assert!(text.contains("graph_add_node"), "{text}");
    }

    #[test]
    fn unknown_operation_uses_generic_line() {
        let data = json!({"operation": "graph_future_op", "success": true, "params": {}});
        let (failed, text) = line(&data);
        assert!(!failed);
        assert!(text.contains("graph_future_op"), "{text}");
    }

    #[test]
    fn every_known_operation_has_a_line() {
        for operation in super::KNOWN_OPERATIONS {
            let data = json!({"operation": operation, "success": true, "params": {}});
            let (_, text) = line(&data);
            assert!(!text.starts_with("tui:"), "{operation}: {text}");
        }
    }
}
