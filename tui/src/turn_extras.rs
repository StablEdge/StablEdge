//! `turn.send` 里和模式一起走的附带参数（计划执行 / 修订、Complex 续跑用；普通发送全是缺省）。
//!
//! 线上名见 `docs/events.md` §7A 的 `turn.send`；宿主侧在 `src-tauri/src/tui_bridge/mode.rs`。

use serde_json::Value;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TurnSendExtras {
    /// 方案上下文，宿主原样透传给 `SendMessageRequest.plan_context`。
    pub plan_context: Option<serde_json::Value>,
    /// 续跑中断的 Complex 方案（只许 `agent_complex`）。
    pub harness_resume: bool,
    /// 续跑的方案 id 和看到的修订号（`harness_plan_id` / `harness_revision`）；修订号过期时
    /// sidecar 在流里报 `harness_stale_revision`。
    pub harness_plan_id: Option<String>,
    pub harness_revision: Option<u64>,
    /// 落库的用户气泡显示这句，发给模型的仍是正文。
    pub display_text: Option<String>,
    /// 待办快照 `[{content, status}]`，宿主透传给 `SendMessageRequest.todos`。
    pub todos: Option<Vec<serde_json::Value>>,
}

impl TurnSendExtras {
    /// 写进 `turn.send` 的参数；缺省的字段不写。
    pub fn apply(&self, params: &mut Value) {
        if let Some(ctx) = &self.plan_context {
            params["plan_context"] = ctx.clone();
        }
        if self.harness_resume {
            params["harness_resume"] = Value::Bool(true);
        }
        if let Some(id) = self.harness_plan_id.as_ref().filter(|id| !id.is_empty()) {
            params["harness_plan_id"] = Value::from(id.clone());
        }
        if let Some(revision) = self.harness_revision {
            params["harness_revision"] = Value::from(revision);
        }
        if let Some(text) = self.display_text.as_ref().filter(|t| !t.trim().is_empty()) {
            params["display_text"] = Value::from(text.clone());
        }
        if let Some(todos) = &self.todos {
            params["todos"] = Value::Array(todos.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn default_adds_nothing() {
        let mut params = json!({"thread_id": "t", "text": "x"});
        TurnSendExtras::default().apply(&mut params);
        assert_eq!(params, json!({"thread_id": "t", "text": "x"}));
    }

    #[test]
    fn fields_map_to_wire_names() {
        let extras = TurnSendExtras {
            plan_context: Some(json!({"intent": "revise"})),
            harness_resume: true,
            harness_plan_id: Some("p1".to_owned()),
            harness_revision: Some(3),
            display_text: Some("执行方案".to_owned()),
            todos: Some(vec![json!({"content": "a", "status": "pending"})]),
        };
        let mut params = json!({});
        extras.apply(&mut params);
        assert_eq!(params["plan_context"]["intent"], "revise");
        assert_eq!(params["harness_resume"], true);
        assert_eq!(params["harness_plan_id"], "p1");
        assert_eq!(params["harness_revision"], 3);
        assert_eq!(params["display_text"], "执行方案");
        assert_eq!(params["todos"][0]["status"], "pending");
    }
}
