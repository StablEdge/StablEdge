//! Complex 方案：流帧进停靠条；打开对话、Complex 轮末向宿主拉一次未完成的方案；「继续 / 放弃」卡的按键。
//! 权威状态在宿主，图形版先动了同一份方案时以宿主回的为准（见 `crate::harness::resume`）。

use crossterm::event::KeyEvent;
use serde_json::{json, Value};

use super::App;
use crate::harness::resume::{abandon_outcome, card_action, is_stale_error, AbandonOutcome};
use crate::harness::CardAction;
use crate::i18n::t;
use crate::mode::Mode;
use crate::protocol::methods;

/// 继续时用户气泡显示的那句（复用图形版按钮文案）。
const KEY_CONTINUE: &str = "chat:harness.resume.continue";
const KEY_ABANDONED: &str = "tui:harness.abandoned";
const KEY_GONE: &str = "tui:harness.gone";
const KEY_STALE_REFRESHED: &str = "tui:harness.staleRefreshed";
const KEY_HIDDEN: &str = "tui:harness.hidden";

impl App {
    fn harness_thread_id(&self) -> Option<String> {
        self.thread.as_ref().map(|t| t.id.clone())
    }

    /// 向宿主拉一次这条对话未完成的方案。拉不到（宿主太旧、sidecar 没起）就当没有，不打扰。
    pub(super) fn refresh_harness(&mut self) {
        let Some(thread_id) = self.harness_thread_id() else {
            return self.harness.clear();
        };
        let result = self
            .call(methods::HARNESS_ACTIVE, json!({ "thread_id": thread_id }))
            .unwrap_or_else(|_| json!({ "harness": Value::Null }));
        self.harness.on_active(&result);
    }

    /// 继续：按 Complex 发一轮续跑（sidecar 续跑时不看正文，从最近的安全检查点接着做）。
    fn resume_harness(&mut self) {
        let Some(card) = self.harness.card.take() else {
            return;
        };
        let previous = (self.modes.current, self.modes.thread_kind);
        self.modes.current = Mode::AgentComplex;
        self.modes.thread_kind = None;
        let text = t(KEY_CONTINUE);
        self.send_turn_with(&text, card.resume_extras(&text));
        if self.turn.is_some() {
            return;
        }
        // 没发出去：模式还原，被放回输入框的按钮文案清掉，以宿主为准重新拉一次。
        (self.modes.current, self.modes.thread_kind) = previous;
        if self.editor.plain() == text {
            self.editor.clear();
        }
        self.refresh_harness();
    }

    /// 放弃：带上看到的修订号；过期就提示后刷新（别处先动了，以宿主为准）。
    fn abandon_harness(&mut self) {
        let (Some(card), Some(thread_id)) = (self.harness.card.clone(), self.harness_thread_id())
        else {
            return;
        };
        let params = json!({
            "thread_id": thread_id,
            "harness_id": card.harness_id,
            "revision": card.revision,
        });
        match self.call(methods::HARNESS_ABANDON, params) {
            Ok(_) => {
                self.harness.clear();
                self.notice(t(KEY_ABANDONED));
            }
            Err(error) => match abandon_outcome(&error.code) {
                AbandonOutcome::Refresh => {
                    self.warn(t(KEY_STALE_REFRESHED));
                    self.refresh_harness();
                }
                AbandonOutcome::Gone => {
                    self.harness.clear();
                    self.notice(t(KEY_GONE));
                }
                AbandonOutcome::Fail => self.fail(&error),
            },
        }
    }

    /// 流帧：方案帧进停靠条（对话流照常由 transcript 处理）。
    pub(super) fn harness_frame(&mut self, frame: &Value) {
        self.harness.on_frame(frame);
    }

    /// 轮末：Complex 这一轮（或续跑被拒）后以宿主为准刷新；中止或出错收尾的记成中断。
    pub(super) fn harness_turn_end(
        &mut self,
        complex: bool,
        interrupted: bool,
        error: Option<&str>,
    ) {
        let stale =
            std::mem::take(&mut self.harness.stale_resume) || error.is_some_and(is_stale_error);
        if stale {
            self.warn(t(KEY_STALE_REFRESHED));
        }
        if !complex && !stale {
            return;
        }
        self.refresh_harness();
        if let Some(card) = self.harness.card.as_mut() {
            card.interrupted |= interrupted;
        }
    }

    /// 卡片露着、输入框空着时的 Enter / Ctrl+X / Esc；返回 true 表示处理了。
    pub(super) fn harness_key(&mut self, key: KeyEvent) -> bool {
        if self.harness.card.is_none() {
            return false;
        }
        let idle = self.editor.is_empty()
            && self.prompts.is_empty()
            && self.overlay.is_none()
            && self.turn.is_none()
            && !self.disconnected;
        match card_action(&key, idle) {
            Some(CardAction::Resume) => self.resume_harness(),
            Some(CardAction::Abandon) => self.abandon_harness(),
            Some(CardAction::Hide) => {
                self.harness.card = None;
                self.flash(t(KEY_HIDDEN));
            }
            None => return false,
        }
        true
    }
}
