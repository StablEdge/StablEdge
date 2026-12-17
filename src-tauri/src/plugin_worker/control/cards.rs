//! 「继续」卡片的宿主内存表（Q312 乙）。
//!
//! 插件 pc.* 暂停时以正常 output 返回 `{ok:false, code:"USER_PAUSED", control:{state:"paused",
//! step, action, resume_token}, ...}`。宿主只认 `control` 里的这四个键，output 顶层其他键
//! （`message` / `cause` / `detail` / `target` 等插件或外部窗口给的文本）一律不读、不存。
//! `resume_token` 收进本表，output 里换成宿主生成的 `card_id`：模型与落库 tool_result 只见
//! card_id。同一 token 映射同一 card_id（插件在同一次暂停内会返回同一 token）。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::{
    ACTION_FIELD, ACTION_PATTERN, CARD_ID_FIELD, CARD_TTL, CONTROL_FIELD, MAX_ACTION_CHARS,
    MAX_CARDS, MAX_RESUME_TOKEN_CHARS, RESUME_TOKEN_FIELD, STATE_FIELD, STATE_PAUSED, STEP_FIELD,
};
use crate::plugin_worker::types::{WorkerCaller, WorkerExecutionPolicy};

/// 一张卡片。只存宿主需要的字段；插件的自由文本不进表。
#[derive(Debug, Clone)]
pub struct ControlCard {
    pub card_id: String,
    pub thread_id: String,
    pub stream_id: Option<String>,
    pub plugin_id: String,
    pub plugin_version: String,
    pub worker_id: String,
    pub policy: WorkerExecutionPolicy,
    pub resume_token: String,
    pub step: Option<u64>,
    pub action: Option<String>,
    created: Instant,
}

impl ControlCard {
    fn expired(&self) -> bool {
        self.created.elapsed() >= CARD_TTL
    }
}

#[derive(Default)]
pub struct ControlCardTable {
    inner: Mutex<HashMap<String, ControlCard>>,
}

/// 步号：只接受非负整数。
pub fn clean_step(value: Option<&Value>) -> Option<u64> {
    value.and_then(Value::as_u64)
}

/// 动作名：截断到 [`MAX_ACTION_CHARS`]、只留可打印字符，并且必须匹配 [`ACTION_PATTERN`]；
/// 否则返回 None（展示通用文案）。
pub fn clean_action(value: Option<&Value>) -> Option<String> {
    let raw = value.and_then(Value::as_str)?;
    let printable: String = raw
        .chars()
        .filter(|character| !character.is_control())
        .take(MAX_ACTION_CHARS)
        .collect();
    let pattern = Regex::new(ACTION_PATTERN).ok()?;
    pattern.is_match(&printable).then_some(printable)
}

impl ControlCardTable {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, ControlCard>> {
        self.inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    /// Agent 入口收到 Worker output 后调用：`control.state == "paused"` 且带合法 token 时
    /// 建卡（或复用同 token 的卡），并把 output 里的 `control` 换成宿主的干净版本
    /// `{state, step, action, card_id}`。其他 output 原样返回。
    pub fn intercept_paused(
        &self,
        caller: &WorkerCaller,
        policy: WorkerExecutionPolicy,
        mut output: Value,
    ) -> Value {
        let Some(control) = output.get(CONTROL_FIELD).and_then(Value::as_object) else {
            return output;
        };
        if control.get(STATE_FIELD).and_then(Value::as_str) != Some(STATE_PAUSED) {
            return output;
        }
        let token = control
            .get(RESUME_TOKEN_FIELD)
            .and_then(Value::as_str)
            .filter(|token| !token.is_empty() && token.chars().count() <= MAX_RESUME_TOKEN_CHARS);
        let (Some(token), Some(thread_id)) = (token, caller.thread_id.as_deref()) else {
            // 没法建卡：不能把 token 原样交给模型，删掉 control 里除 state 以外的键。
            output[CONTROL_FIELD] = json!({ STATE_FIELD: STATE_PAUSED });
            return output;
        };
        let step = clean_step(control.get(STEP_FIELD));
        let action = clean_action(control.get(ACTION_FIELD));
        let card_id = self.upsert(ControlCard {
            card_id: uuid::Uuid::new_v4().to_string(),
            thread_id: thread_id.to_owned(),
            stream_id: caller.stream_id.clone(),
            plugin_id: caller.plugin_id.clone(),
            plugin_version: caller.plugin_version.clone(),
            worker_id: caller.worker_id.clone(),
            policy,
            resume_token: token.to_owned(),
            step,
            action: action.clone(),
            created: Instant::now(),
        });
        let mut clean = Map::new();
        clean.insert(STATE_FIELD.into(), json!(STATE_PAUSED));
        clean.insert(STEP_FIELD.into(), json!(step));
        clean.insert(ACTION_FIELD.into(), json!(action));
        clean.insert(CARD_ID_FIELD.into(), json!(card_id));
        output[CONTROL_FIELD] = Value::Object(clean);
        output
    }

    /// 同一插件 Worker + 同一 token 复用已有卡片，返回 card_id。
    fn upsert(&self, card: ControlCard) -> String {
        let mut cards = self.lock();
        cards.retain(|_, item| !item.expired());
        if let Some(existing) = cards.values().find(|item| {
            item.resume_token == card.resume_token
                && item.plugin_id == card.plugin_id
                && item.worker_id == card.worker_id
                && item.thread_id == card.thread_id
        }) {
            return existing.card_id.clone();
        }
        if cards.len() >= MAX_CARDS {
            if let Some(oldest) = cards
                .values()
                .min_by_key(|item| item.created)
                .map(|item| item.card_id.clone())
            {
                cards.remove(&oldest);
            }
        }
        let card_id = card.card_id.clone();
        cards.insert(card_id.clone(), card);
        card_id
    }

    /// 取卡片副本；过期即删并返回 None。
    pub fn get(&self, card_id: &str) -> Option<ControlCard> {
        let mut cards = self.lock();
        match cards.get(card_id) {
            Some(card) if card.expired() => {
                cards.remove(card_id);
                None
            }
            other => other.cloned(),
        }
    }

    pub fn remove(&self, card_id: &str) -> Option<ControlCard> {
        self.lock().remove(card_id)
    }

    /// 续跑时拿不到插件答复：把取出的卡片放回（保留原创建时间，TTL 不顺延）。
    pub fn restore(&self, card: ControlCard) {
        if !card.expired() {
            self.lock().insert(card.card_id.clone(), card);
        }
    }

    pub fn clear(&self) {
        self.lock().clear();
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    #[cfg(test)]
    pub fn age_for_test(&self, card_id: &str, by: std::time::Duration) {
        if let Some(card) = self.lock().get_mut(card_id) {
            card.created -= by;
        }
    }
}
