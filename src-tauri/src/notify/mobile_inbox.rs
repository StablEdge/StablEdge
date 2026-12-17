//! 收件类提醒的手机推送文字（系统通知方案 D9）：标题、正文、合并组 tag 与电脑上的系统通知同一套
//! （`triggers_inbox`，`chat:osNotify.*` 键），隐私档取用户设置与企业上限里更严的一档（[`super::prefs::current`]）：
//! `source` 档清正文，`none` 档换通用标题。两种宿主都用（图形版没有 `triggers`，这里自己记合并组件数）。
//!
//! 节流（每分钟上限、同组只推一次）不在这里，由调用方 `mobile::push_watch` 管。

use std::collections::BTreeMap;
use std::time::Instant;

use super::policy::{self, Decision, GENERIC_TITLE_KEY};
use super::prefs::{self, NotifyPrefs};
use super::text;
use super::triggers_inbox::{self, Tally};
use crate::host::attention::AttentionEvent;

/// 推到手机上的一条收件类文字。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InboxText {
    pub title: String,
    pub body: String,
    /// 合并组 tag（同电脑通知）：调用方据此做同组节流。
    pub tag: String,
}

/// 记着各合并组件数的文字生成器（一个订阅方一份）。
#[derive(Debug, Default)]
pub(crate) struct MobileInbox {
    tally: Tally,
}

impl MobileInbox {
    /// 收件类事件的文字；不是收件类时 `None`。
    pub(crate) fn text(&mut self, event: &AttentionEvent, now: Instant) -> Option<InboxText> {
        self.text_with(event, now, text::ui_locale(), &prefs::current())
    }

    pub(super) fn text_with(
        &mut self,
        event: &AttentionEvent,
        now: Instant,
        locale: &str,
        prefs: &NotifyPrefs,
    ) -> Option<InboxText> {
        let mut request = triggers_inbox::request_for(event, locale, &mut self.tally, now)?;
        let tag = request.tag.clone().unwrap_or_default();
        policy::present(&mut request, prefs, Decision::Show, || {
            text::render(locale, GENERIC_TITLE_KEY, &BTreeMap::new())
        });
        Some(InboxText {
            title: request.title,
            body: request.body,
            tag,
        })
    }
}

#[cfg(test)]
#[path = "mobile_inbox_tests.rs"]
mod tests;
