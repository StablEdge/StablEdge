//! 手机配对确认卡（终端版）：宿主转来的 `mobile_pair_request` → 一张停靠卡片，
//! 本机用户在这里允许 / 拒绝；与图形版的确认框同时弹，谁先回谁生效（宿主 `decide_pairing`）。
//!
//! 安全上的几条（同图形版「扫码本身不授予任何东西」）：
//! * 默认选中「拒绝」，Enter 只确认当前选中项；要允许必须按 Y，或先用方向键选到「允许」再 Enter。
//! * 卡片弹出时用户可能正在打字：键盘先要停 [`QUIET_MS`] 毫秒没动，卡片才开始认键，
//!   之前的键吞掉并重新计时，免得正在输入的「y」被当成允许。
//! * 倒计时用宿主给的 `expires_at`（毫秒，宿主按 60 秒等），到点按拒绝收卡。
//! * 决定只送一次：卡片在送出时就从状态里取走，后面的键、宿主随后的 `mobile_pair_resolved` 都不再算。

use crossterm::event::KeyCode;
use serde_json::Value;

use super::MobileState;

/// 卡片弹出后键盘要安静这么久（毫秒）才开始认键。
pub const QUIET_MS: i64 = 800;
/// 宿主 `origin.rs` 的来源标注。
pub const VIA_RELAY: &str = "relay";
/// 宿主 `mobile_pair_resolved.outcome`：等满 60 秒没人回。
pub const OUTCOME_TIMEOUT: &str = "timeout";
const MS_PER_SEC: i64 = 1000;

/// 现在的 Unix 毫秒（宿主 `expires_at` 的单位）。
pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// 一张待确认的配对请求。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairPrompt {
    pub request_id: String,
    pub name: String,
    pub model: String,
    pub os: String,
    pub address: String,
    /// 经中转来的（否则局域网直连）。
    pub relay: bool,
    /// Unix 毫秒；过了按拒绝。
    pub expires_at_ms: i64,
    /// 当前选中「允许」；默认 `false`（选中「拒绝」）。
    pub allow_selected: bool,
    /// 这之前的键一律吞掉（见模块说明）。
    quiet_until_ms: i64,
}

/// 卡片认键的结果。
#[derive(Debug, PartialEq, Eq)]
pub enum PromptStep {
    /// 键被卡片吃掉（换选中项、还没开始认键、无关的键）。
    Swallowed,
    /// 已过期：卡片收起，按拒绝处理（宿主那边同时超时）。
    Expired,
    /// 用户作了决定；卡片已从状态里取走。
    Decide { prompt: PairPrompt, allow: bool },
}

/// `mobile_pair_resolved` 对卡片的影响。
#[derive(Debug, PartialEq, Eq)]
pub enum Resolved {
    /// 不是这张卡（或没有卡、本端已经送出决定）。
    Ignore,
    /// 图形版那边先回了（或配对随后失败）：收卡，提示「已在另一处处理」。
    Elsewhere,
    /// 等满了没人回：收卡，提示「已按拒绝处理」。
    TimedOut,
}

impl PairPrompt {
    /// 没有 `request_id` 的当坏事件。
    pub fn parse(data: &Value, now_ms: i64) -> Option<Self> {
        let request_id = text(data, "request_id");
        if request_id.is_empty() {
            return None;
        }
        Some(Self {
            request_id,
            name: text(data, "name"),
            model: text(data, "model"),
            os: text(data, "os"),
            address: text(data, "address"),
            relay: text(data, "via") == VIA_RELAY,
            expires_at_ms: data.get("expires_at").and_then(Value::as_i64).unwrap_or(0),
            allow_selected: false,
            quiet_until_ms: now_ms + QUIET_MS,
        })
    }

    pub fn expired(&self, now_ms: i64) -> bool {
        now_ms >= self.expires_at_ms
    }

    /// 还剩几秒（向上取整，同图形版）。
    pub fn remaining_secs(&self, now_ms: i64) -> u64 {
        let left = self.expires_at_ms.saturating_sub(now_ms).max(0);
        u64::try_from(left.saturating_add(MS_PER_SEC - 1) / MS_PER_SEC).unwrap_or(0)
    }

    /// 卡片开始认键了没有（底边提示据此变淡）。
    pub fn armed(&self, now_ms: i64) -> bool {
        now_ms >= self.quiet_until_ms
    }

    /// 一个键 → 要不要作决定（`Some(allow)`）。不认的键返回 `None`。
    fn decision(&mut self, code: KeyCode, now_ms: i64) -> Option<bool> {
        if !self.armed(now_ms) {
            self.quiet_until_ms = now_ms + QUIET_MS;
            return None;
        }
        match code {
            KeyCode::Left
            | KeyCode::Right
            | KeyCode::Up
            | KeyCode::Down
            | KeyCode::Tab
            | KeyCode::BackTab => {
                self.allow_selected = !self.allow_selected;
                None
            }
            KeyCode::Enter => Some(self.allow_selected),
            KeyCode::Char('y' | 'Y') => Some(true),
            KeyCode::Char('n' | 'N') | KeyCode::Esc => Some(false),
            _ => None,
        }
    }
}

impl MobileState {
    /// 宿主转来一张配对请求。能力位关着（生产开关没开）不弹；新请求顶掉旧卡（同图形版）。
    pub fn open_prompt(&mut self, data: &Value, now_ms: i64) -> bool {
        if !self.available {
            return false;
        }
        match PairPrompt::parse(data, now_ms) {
            Some(prompt) => {
                self.prompt = Some(prompt);
                true
            }
            None => false,
        }
    }

    /// 卡片开着时先由它认键；没有卡片返回 `None`（键照常往下走）。
    pub fn prompt_key(&mut self, code: KeyCode, now_ms: i64) -> Option<PromptStep> {
        let prompt = self.prompt.as_mut()?;
        if prompt.expired(now_ms) {
            self.prompt = None;
            return Some(PromptStep::Expired);
        }
        let allow = match prompt.decision(code, now_ms) {
            Some(allow) => allow,
            None => return Some(PromptStep::Swallowed),
        };
        let prompt = self.prompt.take()?;
        Some(PromptStep::Decide { prompt, allow })
    }

    /// 宿主说这张请求了结了：是这张卡就收起。
    pub fn resolve_prompt(&mut self, data: &Value) -> Resolved {
        let request_id = text(data, "request_id");
        if self.prompt.as_ref().map(|p| p.request_id.as_str()) != Some(request_id.as_str()) {
            return Resolved::Ignore;
        }
        self.prompt = None;
        if text(data, "outcome") == OUTCOME_TIMEOUT {
            Resolved::TimedOut
        } else {
            Resolved::Elsewhere
        }
    }

    /// 到点没回：收卡（宿主那边同一刻按拒绝了结）。收了返回 true。
    pub fn expire_prompt(&mut self, now_ms: i64) -> bool {
        if self.prompt.as_ref().is_some_and(|p| p.expired(now_ms)) {
            self.prompt = None;
            return true;
        }
        false
    }
}

#[cfg(test)]
#[path = "prompt_tests.rs"]
mod tests;
