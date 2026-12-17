//! 桥外调用方（纯终端宿主上的手机随行业务层 `mobile::business::headless`）用的宿主入口：
//! 起一轮、中止、审批 / 回答、Complex 续跑与放弃、模型目录与对话模型、能力清单、建对话。
//!
//! 全部转到终端 `turn.send` / `turn.approve` / `harness.*` / `models.*` 的同一份实现，所以
//! 配额、凭据、模式签名、落库、占位（同一对话同一时间只跑一轮）与终端完全一致；这里只把
//! JSON 参数与桥内错误（[`BridgeError`]）换成桥外好用的形状。

use std::sync::Arc;

use serde_json::{json, Value};

use super::protocol::{codes, BridgeError};
pub(crate) use super::turn_sink::TurnSink;
use crate::commands::agent::models::enabled_model_catalog;

/// 宿主拒绝的大类，调用方按它换成自己的回执码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RefusalKind {
    BadRequest,
    NotFound,
    /// 这条对话正在别处跑一轮（`TURN_BUSY`）。
    Busy,
    /// 没登录 / 没有可用模型 / 宿主还没就绪。
    NotReady,
    /// 规则上不允许（模式不支持、方案修订号过期等）。
    Rejected,
    Internal,
}

/// 宿主拒绝：大类、原始码（终端桥错误码）与已本地化的说明。
#[derive(Debug, Clone)]
pub(crate) struct TurnRefusal {
    pub(crate) kind: RefusalKind,
    pub(crate) code: String,
    pub(crate) message: String,
}

impl From<BridgeError> for TurnRefusal {
    fn from(error: BridgeError) -> Self {
        let kind = match error.code.as_str() {
            codes::BAD_REQUEST => RefusalKind::BadRequest,
            codes::NOT_FOUND => RefusalKind::NotFound,
            codes::TURN_BUSY => RefusalKind::Busy,
            codes::NOT_READY | codes::NO_MODEL => RefusalKind::NotReady,
            codes::MODE_UNSUPPORTED | codes::HARNESS_STALE | codes::UNSUPPORTED => {
                RefusalKind::Rejected
            }
            _ => RefusalKind::Internal,
        };
        Self {
            kind,
            code: error.code,
            message: error.message,
        }
    }
}

impl TurnRefusal {
    /// 调用方手里的状态已过期（Complex 方案修订号被别处先改了，`HARNESS_STALE`）。
    pub(crate) fn is_stale(&self) -> bool {
        self.code == codes::HARNESS_STALE
    }
}

pub(crate) type HostResult<T> = Result<T, TurnRefusal>;

/// 起一轮要的全部输入。`mode` 是终端模式名（`chat` / `plan` / `agent_lite` / `agent_complex`），
/// `None` 按对话记下的模式；`model` / `effort` 为 `None` 按对话记下的。
#[derive(Debug, Clone, Default)]
pub(crate) struct TurnInput {
    pub(crate) thread_id: String,
    pub(crate) text: String,
    /// 落库的用户气泡显示这句（续跑卡），发给模型的仍是 `text`。
    pub(crate) display_text: Option<String>,
    pub(crate) mode: Option<String>,
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
    pub(crate) explicit_skills: Vec<String>,
    /// `[{path, name, mime_type}]`，同图形版 `imageAttachments`。
    pub(crate) image_attachments: Vec<Value>,
    /// Complex 续跑：`(plan_id, revision)`。
    pub(crate) harness: Option<(String, u64)>,
    /// 模型失败续跑（图形版 `resume: true`）：不写用户消息。
    pub(crate) resume_failure: bool,
    /// 这条对话点亮的插件；空表示不带（同终端）。
    pub(crate) plugins: Vec<String>,
}

fn text_of(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn turn_params(input: &TurnInput) -> Value {
    let mut params = json!({ "thread_id": input.thread_id, "text": input.text });
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(value) = value {
            params[key] = value;
        }
    };
    put("mode", input.mode.clone().map(Value::from));
    put("model", input.model.clone().map(Value::from));
    put("effort", input.effort.clone().map(Value::from));
    put("display_text", input.display_text.clone().map(Value::from));
    if let Some((plan_id, revision)) = &input.harness {
        put("harness_resume", Some(Value::Bool(true)));
        put("harness_plan_id", Some(Value::from(plan_id.as_str())));
        put("harness_revision", Some(Value::from(*revision)));
    }
    params
}

/// 起一轮：与终端 `turn.send` 同一条路，帧与收尾交给 `sink`。返回时用户消息已落库、这一轮已在跑。
pub(crate) async fn start_turn(input: TurnInput, sink: Arc<dyn TurnSink>) -> HostResult<()> {
    let params = turn_params(&input);
    let TurnInput {
        explicit_skills,
        image_attachments,
        resume_failure,
        plugins,
        ..
    } = input;
    super::turn::send_with(sink, &params, resume_failure, move |request| {
        if !explicit_skills.is_empty() {
            request.explicit_skills = Some(explicit_skills);
        }
        if !image_attachments.is_empty() {
            request.image_attachments = Some(image_attachments);
        }
        if !plugins.is_empty() {
            request.activated_plugin_ids = Some(plugins);
        }
        if resume_failure {
            request.resume = true;
            request.message = String::new();
        }
    })
    .await?;
    Ok(())
}

/// 停掉一轮（与终端 `turn.abort`、图形版点停止同一个宿主命令）；失败只记日志。
pub(crate) async fn abort_stream(stream_id: &str) {
    super::turn_hitl::abort_stream(stream_id).await;
}

/// 回审批卡。`scope`：`once` / `category` / `turn`。
pub(crate) async fn approve(
    approval_id: &str,
    approved: bool,
    tool_name: Option<&str>,
    scope: &str,
) -> HostResult<Value> {
    let params = json!({
        "approval_id": approval_id, "approved": approved, "tool_name": tool_name, "scope": scope,
    });
    Ok(super::turn_hitl::approve(&params).await?)
}

/// 答提问卡：`answers` 是 `[{question_id, selected, free_text}]`。
pub(crate) async fn answer(question_id: &str, answers: Value) -> HostResult<Value> {
    Ok(super::turn_hitl::submit_answer(question_id, answers).await?)
}

/// 这条对话当前未完成的 Complex 方案（`harness.active` 的 `harness`）；没有为 `None`。
pub(crate) async fn harness_active(thread_id: &str) -> HostResult<Option<Value>> {
    let reply = super::harness::active(&json!({ "thread_id": thread_id })).await?;
    Ok(reply.get("harness").filter(|h| !h.is_null()).cloned())
}

/// 放弃 Complex 方案（修订号对不上回 `Rejected`）。
pub(crate) async fn harness_abandon(
    thread_id: &str,
    harness_id: &str,
    revision: u64,
) -> HostResult<()> {
    let params = json!({ "thread_id": thread_id, "harness_id": harness_id, "revision": revision });
    super::harness::abandon(&params).await?;
    Ok(())
}

/// 模型目录：可用 key（目录顺序）与终端整形后的目录项（`{key, display_name, thinking_efforts
/// [{id, display_name, is_default}], access_scope, group?}`）。
pub(crate) struct Catalog {
    pub(crate) keys: Vec<String>,
    pub(crate) items: Vec<Value>,
}

pub(crate) async fn model_catalog() -> Catalog {
    let catalog = enabled_model_catalog(crate::host::app_state()).await;
    let items = super::models_shape::catalog_items(&catalog.keys, &catalog.models);
    Catalog {
        keys: catalog.keys,
        items,
    }
}

/// 对话记下的模型与这一轮实际会用的档位 id（同终端 `models.list {thread_id}`）。
pub(crate) async fn thread_model(thread_id: &str) -> HostResult<(Option<String>, Option<String>)> {
    let reply = super::models::list(&json!({ "thread_id": thread_id })).await?;
    let text = |key: &str| reply.get(key).and_then(Value::as_str).map(str::to_owned);
    Ok((text("current"), text("current_effort")))
}

/// 给对话换模型，可顺带换档位 id（同终端 `thread.model.set`）。
pub(crate) async fn set_thread_model(
    thread_id: &str,
    model: &str,
    effort: Option<&str>,
) -> HostResult<()> {
    let mut params = json!({ "thread_id": thread_id, "model": model });
    if let Some(effort) = effort {
        params["effort"] = Value::from(effort);
    }
    super::models::set_model(&params).await?;
    Ok(())
}

/// 能力清单（同终端 `capabilities.list`：技能、插件、MCP 分组）。
pub(crate) async fn capabilities() -> HostResult<Value> {
    Ok(super::capabilities::list(&json!({})).await?)
}

/// 建一条空对话（同终端 `threads.create`），可归到项目（uuid）下；返回新对话 id。
pub(crate) async fn create_thread(workspace: Option<&str>) -> HostResult<String> {
    let params = match workspace {
        Some(uuid) => json!({ "workspace": uuid }),
        None => json!({}),
    };
    let reply = super::threads::create(&params).await?;
    Ok(text_of(&reply, "id"))
}

/// 新对话 id（与终端 `threads.create`、图形版 `createThreadId` 同形）；分叉时由调用方先定好。
pub(crate) fn new_thread_id() -> String {
    super::threads::new_thread_id()
}

/// 对话记下的终端模式名（`chat` / `plan` / `agent_lite` / `agent_complex` / `task` / `focus` / `team`）；
/// 正在专注的对话为 `focus`，没记过为 `None`。
pub(crate) async fn thread_mode(thread_id: &str) -> Option<&'static str> {
    if super::focus::is_active(thread_id) {
        return Some(super::mode::names::FOCUS);
    }
    let state = crate::host::app_state();
    let signature = crate::commands::storage::tui_threads::mode_signature(state, thread_id)
        .await
        .unwrap_or(None);
    mode_from(thread_id, signature.as_deref())
}

/// 同 [`thread_mode`]，模式签名由调用方给（对话列表里已经带着，免得逐条再查库）。
pub(crate) fn mode_from(thread_id: &str, signature: Option<&str>) -> Option<&'static str> {
    if super::focus::is_active(thread_id) {
        return Some(super::mode::names::FOCUS);
    }
    super::mode::mode_name(signature)
}

/// 通知图形版侧栏与终端「这条对话变了」（`busy` 为真表示开始跑）。
pub(crate) fn notify_thread(thread_id: &str, busy: bool) {
    super::threads::notify_thread(thread_id, busy);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_codes_map_to_refusal_kinds() {
        let kind = |code: &str| TurnRefusal::from(BridgeError::new(code, "x")).kind;
        assert_eq!(kind(codes::BAD_REQUEST), RefusalKind::BadRequest);
        assert_eq!(kind(codes::NOT_FOUND), RefusalKind::NotFound);
        assert_eq!(kind(codes::TURN_BUSY), RefusalKind::Busy);
        assert_eq!(kind(codes::NOT_READY), RefusalKind::NotReady);
        assert_eq!(kind(codes::NO_MODEL), RefusalKind::NotReady);
        assert_eq!(kind(codes::MODE_UNSUPPORTED), RefusalKind::Rejected);
        assert_eq!(kind(codes::HARNESS_STALE), RefusalKind::Rejected);
        assert_eq!(kind(codes::STORAGE_FAILED), RefusalKind::Internal);
        // 过期只认修订号过期，同属 Rejected 的模式不支持不算。
        let stale = |code: &str| TurnRefusal::from(BridgeError::new(code, "x")).is_stale();
        assert!(stale(codes::HARNESS_STALE));
        assert!(!stale(codes::MODE_UNSUPPORTED));
    }

    #[test]
    fn turn_params_carry_only_given_fields() {
        let input = TurnInput {
            thread_id: "thread-1".into(),
            text: "hi".into(),
            mode: Some("agent_complex".into()),
            harness: Some(("p1".into(), 3)),
            ..TurnInput::default()
        };
        let params = turn_params(&input);
        assert_eq!(params["mode"], "agent_complex");
        assert_eq!(params["harness_resume"], true);
        assert_eq!(params["harness_plan_id"], "p1");
        assert_eq!(params["harness_revision"], 3);
        assert!(params.get("model").is_none());
        assert!(params.get("display_text").is_none());
    }
}
