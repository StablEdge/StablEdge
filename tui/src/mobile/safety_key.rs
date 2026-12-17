//! 安全公钥确认卡（终端版）：宿主转来的 `mobile_safety_key_request` → 一张停靠卡片，
//! 本机用户核对设备名、型号和**完整指纹**后同意 / 拒绝；与图形版同时弹，谁先回谁生效。
//!
//! * 宿主明确列出 `mobile.safety_key`（[`super::MobileCaps::safety_key`]）且总闸开着才弹。
//! * 同时有几张请求时排队（[`SafetyKeys`]），一次只显示队首一张；队首了结后下一张顶上来，
//!   键盘安静期（同配对卡的 `QUIET_MS`）从它露出来那一刻重新算，免得正在按的键落到新卡上。
//! * 只认 Y（同意）和 N / Esc（拒绝），Enter 不算数：这张卡同意了手机就能调整安全档。
//! * 决定只送一次：送出时就从队列里取走，后面的键、随后的 `mobile_safety_key_resolved` 都不再算。
//! * 指纹只上卡片，不进日志，也不写进对话记录。

use std::collections::VecDeque;

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::prompt::QUIET_MS;
use super::MobileState;

/// `mobile_safety_key_resolved.outcome`。
pub const OUTCOME_ACCEPTED: &str = "accepted";
pub const OUTCOME_REJECTED: &str = "rejected";
pub const OUTCOME_TIMEOUT: &str = "timeout";
const MS_PER_SEC: i64 = 1000;
/// `mobile.safety_key.decide` 的参数名与结果字段。
const PARAM_REQUEST_ID: &str = "request_id";
const PARAM_ALLOW: &str = "allow";
const RESOLVED_FIELD: &str = "resolved";

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// 一张待确认的安全公钥请求。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SafetyKeyPrompt {
    pub request_id: String,
    pub device_id: String,
    pub device_name: String,
    pub model: String,
    /// 完整指纹：卡片上一字不落地显示（折行，不截断）。
    pub fingerprint: String,
    /// Unix 毫秒；过了按拒绝。
    pub expires_at_ms: i64,
    /// 这之前的键一律吞掉（见模块说明）。
    quiet_until_ms: i64,
}

impl SafetyKeyPrompt {
    /// 没有 `request_id` 的当坏事件。
    pub fn parse(data: &Value, now_ms: i64) -> Option<Self> {
        let request_id = text(data, "request_id");
        if request_id.is_empty() {
            return None;
        }
        Some(Self {
            request_id,
            device_id: text(data, "device_id"),
            device_name: text(data, "device_name"),
            model: text(data, "model"),
            fingerprint: text(data, "fingerprint"),
            expires_at_ms: data.get("expires_at").and_then(Value::as_i64).unwrap_or(0),
            quiet_until_ms: now_ms + QUIET_MS,
        })
    }

    /// 结果行里怎么称呼这台手机：设备名，没有就型号，再没有就设备 id。
    pub fn label(&self) -> &str {
        [&self.device_name, &self.model, &self.device_id]
            .into_iter()
            .find(|s| !s.is_empty())
            .map_or("", String::as_str)
    }

    pub fn expired(&self, now_ms: i64) -> bool {
        now_ms >= self.expires_at_ms
    }

    /// 还剩几秒（向上取整）。
    pub fn remaining_secs(&self, now_ms: i64) -> u64 {
        let left = self.expires_at_ms.saturating_sub(now_ms).max(0);
        u64::try_from(left.saturating_add(MS_PER_SEC - 1) / MS_PER_SEC).unwrap_or(0)
    }

    /// 卡片开始认键了没有（底边提示据此变淡）。
    pub fn armed(&self, now_ms: i64) -> bool {
        now_ms >= self.quiet_until_ms
    }

    /// 一个键 → 要不要作决定（`Some(allow)`）。安静期里的键吞掉并重新计时。
    fn decision(&mut self, code: KeyCode, now_ms: i64) -> Option<bool> {
        if !self.armed(now_ms) {
            self.quiet_until_ms = now_ms + QUIET_MS;
            return None;
        }
        match code {
            KeyCode::Char('y' | 'Y') => Some(true),
            KeyCode::Char('n' | 'N') | KeyCode::Esc => Some(false),
            _ => None,
        }
    }
}

/// 排队的请求；队首就是正在显示的那张。
#[derive(Debug, Default)]
pub struct SafetyKeys {
    queue: VecDeque<SafetyKeyPrompt>,
}

/// 卡片认键的结果。
#[derive(Debug, PartialEq, Eq)]
pub enum SafetyStep {
    /// 键被卡片吃掉（还没开始认键、无关的键）。
    Swallowed,
    /// 已过期：卡片收起，按拒绝处理（宿主那边同时超时）。
    Expired(SafetyKeyPrompt),
    /// 用户作了决定；卡片已从队列里取走。
    Decide {
        prompt: SafetyKeyPrompt,
        allow: bool,
    },
}

/// 一张卡怎么收场的（对话记录里写哪一行）。
#[derive(Debug, PartialEq, Eq)]
pub enum SafetyEnd {
    /// 本机同意 / 拒绝，宿主确认生效了。
    Allowed,
    Rejected,
    /// 别处（图形版）先回了。
    AllowedElsewhere,
    RejectedElsewhere,
    /// 本机送出时宿主说已经了结，但不知道是怎么了结的。
    Elsewhere,
    /// 等满了没人回：按拒绝处理。
    TimedOut,
}

/// `mobile.safety_key.decide` 的参数。
pub fn decide_params(request_id: &str, allow: bool) -> Value {
    json!({ PARAM_REQUEST_ID: request_id, PARAM_ALLOW: allow })
}

/// decide 的结果 → 怎么收场：`resolved: false` 说明别处先回了，或者已经超时。
pub fn decide_end(result: &Value, allow: bool, expired: bool) -> SafetyEnd {
    match result.get(RESOLVED_FIELD).and_then(Value::as_bool) {
        Some(true) if allow => SafetyEnd::Allowed,
        Some(true) => SafetyEnd::Rejected,
        _ if expired => SafetyEnd::TimedOut,
        _ => SafetyEnd::Elsewhere,
    }
}

impl SafetyKeys {
    /// 取走队首，下一张从现在起重新算安静期。
    fn pop_front(&mut self, now_ms: i64) -> Option<SafetyKeyPrompt> {
        let front = self.queue.pop_front();
        if let Some(next) = self.queue.front_mut() {
            next.quiet_until_ms = now_ms + QUIET_MS;
        }
        front
    }

    pub fn clear(&mut self) {
        self.queue.clear();
    }
}

impl MobileState {
    /// 正在显示的那张安全公钥确认卡。
    pub fn safety_key(&self) -> Option<&SafetyKeyPrompt> {
        self.safety_keys.queue.front()
    }

    /// 除了正在显示的，还有几张在排队。
    pub fn safety_keys_waiting(&self) -> usize {
        self.safety_keys.queue.len().saturating_sub(1)
    }

    /// 停靠位上有没有手机的确认卡（配对卡或安全公钥卡）：有就按键、提示行都归它。
    pub fn card_open(&self) -> bool {
        self.prompt.is_some() || self.safety_key().is_some()
    }

    /// 宿主转来一张安全公钥请求：能力没列、总闸关着不收；同一个请求不重复排。
    pub fn open_safety_key(&mut self, data: &Value, now_ms: i64) -> bool {
        if !self.available || !self.caps.safety_key {
            return false;
        }
        let Some(prompt) = SafetyKeyPrompt::parse(data, now_ms) else {
            return false;
        };
        let queue = &mut self.safety_keys.queue;
        if queue.iter().any(|p| p.request_id == prompt.request_id) {
            return false;
        }
        queue.push_back(prompt);
        true
    }

    /// 卡片开着时由它认键；没有卡片返回 `None`（键照常往下走）。
    pub fn safety_key_press(&mut self, code: KeyCode, now_ms: i64) -> Option<SafetyStep> {
        if self.safety_key()?.expired(now_ms) {
            let prompt = self.safety_keys.pop_front(now_ms)?;
            return Some(SafetyStep::Expired(prompt));
        }
        let front = self.safety_keys.queue.front_mut()?;
        let Some(allow) = front.decision(code, now_ms) else {
            return Some(SafetyStep::Swallowed);
        };
        let prompt = self.safety_keys.pop_front(now_ms)?;
        Some(SafetyStep::Decide { prompt, allow })
    }

    /// 宿主说这张请求了结了：还在队列里（本机没回过）就取走，返回怎么收场的。
    pub fn resolve_safety_key(
        &mut self,
        data: &Value,
        now_ms: i64,
    ) -> Option<(SafetyKeyPrompt, SafetyEnd)> {
        let request_id = text(data, "request_id");
        let at = self
            .safety_keys
            .queue
            .iter()
            .position(|p| p.request_id == request_id)?;
        let prompt = if at == 0 {
            self.safety_keys.pop_front(now_ms)?
        } else {
            self.safety_keys.queue.remove(at)?
        };
        let end = match text(data, "outcome").as_str() {
            OUTCOME_ACCEPTED => SafetyEnd::AllowedElsewhere,
            OUTCOME_REJECTED => SafetyEnd::RejectedElsewhere,
            OUTCOME_TIMEOUT => SafetyEnd::TimedOut,
            _ => SafetyEnd::Elsewhere,
        };
        Some((prompt, end))
    }

    /// 到点没回的（队首和排队的都算）一起取走，按拒绝处理；返回取走的。
    pub fn expire_safety_keys(&mut self, now_ms: i64) -> Vec<SafetyKeyPrompt> {
        let mut gone = Vec::new();
        let front_expired = self.safety_key().is_some_and(|p| p.expired(now_ms));
        let queue = std::mem::take(&mut self.safety_keys.queue);
        for prompt in queue {
            if prompt.expired(now_ms) {
                gone.push(prompt);
            } else {
                self.safety_keys.queue.push_back(prompt);
            }
        }
        if front_expired {
            if let Some(next) = self.safety_keys.queue.front_mut() {
                next.quiet_until_ms = now_ms + QUIET_MS;
            }
        }
        gone
    }
}

#[cfg(test)]
#[path = "safety_key_tests.rs"]
mod tests;
