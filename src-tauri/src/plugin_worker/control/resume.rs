//! 「继续」卡片的状态查询与续跑（`plugin_control_status` / `plugin_control_resume` 的业务层）。
//!
//! 解析插件答复一律 fail closed：output 不是对象、缺字段、state 未知都按不可继续处理。
//! 删表项只在"插件明确答复"时做；Worker 不在运行、超时、传输失败这类拿不到答复的情况
//! 只对前端显示 expired，表项保留到 2h TTL，Worker 恢复后还能继续。
//!
//! 调 Worker 的动作以 [`ControlInvoker`] 注入：生产里是 [`broker_invoker`]（origin=host、
//! 仅在已运行时调用），单测里换成桩。

use std::future::Future;
use std::pin::Pin;

use serde_json::{json, Value};

use super::cards::{clean_action, clean_step, ControlCard, ControlCardTable};
use super::notify::{invoke_host, HostTarget};
use super::{
    ACTION_FIELD, METHOD_RESUME, METHOD_STATUS, OK_FIELD, RESUME_TOKEN_FIELD, STATE_FIELD,
    STATE_PAUSED, STEP_FIELD,
};
use crate::plugin_worker::codes::{
    PLUGIN_CONTROL_CARD_THREAD_MISMATCH, PLUGIN_CONTROL_RESUME_EXPIRED, PLUGIN_CONTROL_THREAD_BUSY,
};
use crate::plugin_worker::HostWorkerBroker;

/// 系统消息正文：宿主常量拼接，只嵌入清洗过的步号与动作名。
const RESUME_CONTENT_PREFIX: &str = "用户在对话里点了「继续」，插件已恢复执行";
const RESUME_CONTENT_STEP: &str = "（第 {step} 步）";
const RESUME_CONTENT_ACTION: &str = "，当前动作 {action}";
const RESUME_CONTENT_SUFFIX: &str = "。请接着完成暂停前的任务。";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CardState {
    Active,
    Expired,
}

impl CardState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Expired => "expired",
        }
    }
}

pub type InvokeFuture<'a> = Pin<Box<dyn Future<Output = Result<Value, String>> + Send + 'a>>;

/// 以宿主身份调卡片所属 Worker 的 `method`，返回插件 output。
pub trait ControlInvoker: Send + Sync {
    fn call<'a>(
        &'a self,
        card: &'a ControlCard,
        method: &'static str,
        input: Value,
    ) -> InvokeFuture<'a>;
}

struct BrokerInvoker<'b>(&'b HostWorkerBroker);

impl ControlInvoker for BrokerInvoker<'_> {
    fn call<'a>(
        &'a self,
        card: &'a ControlCard,
        method: &'static str,
        input: Value,
    ) -> InvokeFuture<'a> {
        Box::pin(async move {
            let target = HostTarget {
                plugin_id: &card.plugin_id,
                plugin_version: &card.plugin_version,
                worker_id: &card.worker_id,
                policy: card.policy,
                thread_id: Some(&card.thread_id),
                stream_id: card.stream_id.as_deref(),
            };
            invoke_host(self.0, &target, method, &input).await
        })
    }
}

pub fn broker_invoker(broker: &HostWorkerBroker) -> impl ControlInvoker + '_ {
    BrokerInvoker(broker)
}

fn is_ok(output: &Value) -> bool {
    output.get(OK_FIELD).and_then(Value::as_bool) == Some(true)
}

/// 表里没有 → expired（不调 Worker）；有 → 调 `control.status`。
pub async fn card_status(
    table: &ControlCardTable,
    invoker: &dyn ControlInvoker,
    card_id: &str,
) -> CardState {
    let Some(card) = table.get(card_id) else {
        return CardState::Expired;
    };
    let input = json!({ RESUME_TOKEN_FIELD: card.resume_token });
    match invoker.call(&card, METHOD_STATUS, input).await {
        Ok(output)
            if is_ok(&output)
                && output.get(STATE_FIELD).and_then(Value::as_str) == Some(STATE_PAUSED) =>
        {
            CardState::Active
        }
        Ok(_) => {
            // 插件明确答复不可继续（含形状不对）：删表项。
            table.remove(card_id);
            CardState::Expired
        }
        Err(_) => CardState::Expired,
    }
}

/// 续跑成功后的系统消息正文。
pub fn resume_content(step: Option<u64>, action: Option<&str>) -> String {
    let mut content = RESUME_CONTENT_PREFIX.to_owned();
    if let Some(step) = step {
        content.push_str(&RESUME_CONTENT_STEP.replace("{step}", &step.to_string()));
    }
    if let Some(action) = action {
        content.push_str(&RESUME_CONTENT_ACTION.replace("{action}", action));
    }
    content.push_str(RESUME_CONTENT_SUFFIX);
    content
}

/// 校验卡片归属与对话空闲 → 调 `control.resume` → 成功即一次性消耗卡片，返回系统消息正文。
///
/// 调 Worker 前先把卡片从表里取出（并发点两次只有一次能拿到）；拿不到插件答复时放回。
pub async fn resume_card(
    table: &ControlCardTable,
    invoker: &dyn ControlInvoker,
    thread_id: &str,
    card_id: &str,
    thread_busy: bool,
) -> Result<String, &'static str> {
    let card = table.get(card_id).ok_or(PLUGIN_CONTROL_RESUME_EXPIRED)?;
    if card.thread_id != thread_id {
        return Err(PLUGIN_CONTROL_CARD_THREAD_MISMATCH);
    }
    if thread_busy {
        return Err(PLUGIN_CONTROL_THREAD_BUSY);
    }
    let card = table.remove(card_id).ok_or(PLUGIN_CONTROL_RESUME_EXPIRED)?;
    let input = json!({ RESUME_TOKEN_FIELD: card.resume_token });
    match invoker.call(&card, METHOD_RESUME, input).await {
        Ok(output) if is_ok(&output) => {
            let step = clean_step(output.get(STEP_FIELD)).or(card.step);
            let action = clean_action(output.get(ACTION_FIELD)).or_else(|| card.action.clone());
            Ok(resume_content(step, action.as_deref()))
        }
        // 插件明确答复（RESUME_EXPIRED / ok:false / 形状不对）：卡片已消耗，不放回。
        Ok(_) => Err(PLUGIN_CONTROL_RESUME_EXPIRED),
        Err(_) => {
            table.restore(card);
            Err(PLUGIN_CONTROL_RESUME_EXPIRED)
        }
    }
}
