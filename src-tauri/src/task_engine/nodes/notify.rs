//! notify：发一条任务通知（同 `task/runners/notify.ts`，尽力而为，不让任务链失败）。
//!
//! 标题 = 解析后的 `title` 去空白（为空时订阅方回落「任务」）；正文 = 解析后的 `body` 去空白，空了用
//! 上游 `input` 口的字符串。经 [`attention::publish`] 发 `AttentionKind::TaskNotify`：系统通知与手机
//! 推送订阅它；没人订阅时丢掉（图形版窗口里任务由前端引擎跑，用的是前端自己的通知）。
//! 终端桥另广播一条 `task.notify`（没有终端连着时也丢掉）。

use serde_json::Value;

use super::{mismatch, outputs};
use crate::commands::task_storage::types::TaskNode;
use crate::host::attention;
use crate::task_engine::constants::{ports, LOG_LEVEL_INFO};
use crate::task_engine::registry::{FlowOutputs, NodeCall, NodeError, NodeFuture, Outputs};
use crate::task_engine::template::resolve_string;
use crate::task_engine::text::{keys, RunText};

/// 通知的标题与正文（纯函数，单测用）。
fn texts(
    title: &str,
    body: &str,
    inputs: &Outputs,
    flow: &FlowOutputs,
) -> Result<(String, String), NodeError> {
    let title = resolve_string(title, flow).map_err(NodeError::Failed)?;
    let body = resolve_string(body, flow).map_err(NodeError::Failed)?;
    let body = match body.trim() {
        "" => match inputs.get(ports::INPUT) {
            Some(Value::String(text)) => text.clone(),
            _ => String::new(),
        },
        text => text.to_string(),
    };
    Ok((title.trim().to_string(), body))
}

pub(crate) fn run(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Notify { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let (title, body) = texts(&config.title, &config.body, call.inputs, call.outputs)?;
        let env = call.env;
        attention::publish(attention::task_notify(
            &env.task_id,
            &env.run_id,
            call.node_id,
            &title,
            &body,
        ));
        crate::tui_bridge::notify_task_notify(&env.task_id, &env.run_id, &title, &body);
        call.log(LOG_LEVEL_INFO, &RunText::new(keys::NOTIFY_SENT));
        Ok(outputs([(ports::TRIGGER, Value::Bool(true))]))
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn body_falls_back_to_the_input_string_only() {
        let flow = FlowOutputs::new();
        let mut inputs = Outputs::new();
        inputs.insert(ports::INPUT.into(), json!("from agent"));
        let texts_of = |inputs: &Outputs| texts("  T  ", " ", inputs, &flow).expect("resolves");
        assert_eq!(texts_of(&inputs), ("T".into(), "from agent".into()));
        inputs.insert(ports::INPUT.into(), json!({"a": 1}));
        assert_eq!(texts_of(&inputs), ("T".into(), String::new()));
        let own = texts("", " b ", &inputs, &flow).expect("resolves");
        assert_eq!(own, (String::new(), "b".into()));
    }
}
