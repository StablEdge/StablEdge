//! 中断后的「继续 / 放弃」卡（同图形版 `HarnessInterruptedCard`）：数据、按键、宿主结果的归类。
//!
//! 权威状态在宿主（sidecar 的 harness 存储）：卡片只记打开对话或轮末 `harness.active` 拿到的那一份；
//! 图形版先动了同一份方案时，这边的修订号就过期了，宿主回 `HARNESS_STALE`，提示后重新拉一次。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::Value;

use super::{wire, HarnessProgress};
use crate::protocol::codes;
use crate::turn_extras::TurnSendExtras;

/// 放弃的键（Ctrl+X 没被别的功能占）。
pub const ABANDON_CHAR: char = 'x';
/// sidecar 续跑时修订号过期的分类（`python/app/llm/proxy/errors.py::CATEGORY_HARNESS_STALE`）。
pub const STALE_CATEGORY: &str = "harness_stale_revision";
/// 轮末错误串里认过期的词（同图形版 `sidecar.ts::classifyConflict`：含 harness 且含 stale 或 revision）。
const STALE_WORD_HARNESS: &str = "harness";
const STALE_WORDS: [&str; 2] = ["stale", "revision"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResumeCard {
    pub harness_id: String,
    pub revision: u64,
    pub title: String,
    /// 从哪一步继续（当前步骤的正文；拿不到为空）。
    pub step: String,
    pub done: usize,
    pub total: usize,
    /// 上一轮是被中断的（否则是暂停、等你回复）。
    pub interrupted: bool,
}

impl ResumeCard {
    /// `harness.active` 的结果 `{harness}`：只有还在走（`active`）且能续跑的才出卡。
    pub fn from_active(result: &Value) -> Option<Self> {
        let harness = result.get("harness").filter(|h| !h.is_null())?;
        let resumable = harness.get("resumable").and_then(Value::as_bool) == Some(true);
        let lifecycle = harness.get("lifecycle").and_then(Value::as_str);
        if !resumable || lifecycle != Some(wire::LIFECYCLE_ACTIVE) {
            return None;
        }
        let progress = HarnessProgress::from_active(harness)?;
        let revision = harness.get("revision").and_then(Value::as_u64)?;
        let current_id = harness
            .get("current_step_id")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let index = harness
            .get("current_step_index")
            .and_then(Value::as_u64)
            .and_then(|i| usize::try_from(i).ok())
            .unwrap_or(0);
        let step = progress
            .steps
            .iter()
            .find(|s| !current_id.is_empty() && s.id == current_id)
            .or_else(|| progress.steps.get(index))
            .map(|s| s.content.clone())
            .unwrap_or_default();
        Some(Self {
            harness_id: progress.harness_id.clone(),
            revision,
            title: progress.title.clone(),
            step,
            done: progress.done_count(),
            total: progress.steps.len(),
            interrupted: harness.get("interrupted").and_then(Value::as_bool) == Some(true),
        })
    }

    /// 继续：`turn.send` 带上续跑参数，用户气泡显示 `text`（sidecar 续跑时不看正文）。
    pub fn resume_extras(&self, text: &str) -> TurnSendExtras {
        TurnSendExtras {
            harness_resume: true,
            harness_plan_id: Some(self.harness_id.clone()),
            harness_revision: Some(self.revision),
            display_text: Some(text.to_owned()),
            ..TurnSendExtras::default()
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CardAction {
    Resume,
    Abandon,
    Hide,
}

/// 卡片露着时的按键：Enter 继续、Ctrl+X 放弃、Esc 收起。`idle` 为输入框空着、没有审批 / 提问卡、
/// 没有浮层、没有在跑的轮次；不空闲时这些键照常给别人。
pub fn card_action(key: &KeyEvent, idle: bool) -> Option<CardAction> {
    if !idle {
        return None;
    }
    let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
    match key.code {
        KeyCode::Enter if key.modifiers.is_empty() => Some(CardAction::Resume),
        KeyCode::Char(c) if ctrl && c.eq_ignore_ascii_case(&ABANDON_CHAR) => {
            Some(CardAction::Abandon)
        }
        KeyCode::Esc => Some(CardAction::Hide),
        _ => None,
    }
}

/// `harness.abandon` 失败后怎么办。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AbandonOutcome {
    /// 修订号过期：别处先动了，提示后重新拉一次（以宿主为准）。
    Refresh,
    /// 方案已经没了：收起卡片。
    Gone,
    /// 其他失败：照常报错，卡片留着。
    Fail,
}

pub fn abandon_outcome(code: &str) -> AbandonOutcome {
    match code {
        codes::HARNESS_STALE => AbandonOutcome::Refresh,
        codes::NOT_FOUND => AbandonOutcome::Gone,
        _ => AbandonOutcome::Fail,
    }
}

/// 续跑那一轮因修订号过期被拒：流里的 `error` 帧带分类，或轮末错误串里认得出。
pub fn is_stale_frame(frame: &Value) -> bool {
    let field = |k: &str| frame.get(k).and_then(Value::as_str).unwrap_or_default();
    field("type") == crate::protocol::frames::ERROR
        && (field("category") == STALE_CATEGORY || is_stale_error(field("message")))
}

pub fn is_stale_error(text: &str) -> bool {
    let text = text.to_lowercase().replace('-', "_");
    text.contains(STALE_CATEGORY)
        || (text.contains(STALE_WORD_HARNESS) && STALE_WORDS.iter().any(|w| text.contains(w)))
}
