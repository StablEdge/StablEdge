//! 企业通知待处理（Q-314 关键词命中提醒；事件见 `host::attention_inbox::notice_pending`）的系统通知文字。
//!
//! 纯终端宿主出系统通知，两种宿主的手机推送（`notify::mobile_inbox`）用同一份文字；图形版电脑上不弹
//! （通知中心角标已有，前端不订这一类）。只说件数：标题「有 N 条企业通知待处理」，正文引导去通知中心，
//! 不带员工名、命中词、片段（对齐稿 §7.2）。待处理，主题 `action`，合并组 tag [`TAG_NOTICE`]：同 tag 原地替换，
//! `count` 是当前待处理总数（不是增量），所以不用记件数。

use std::collections::BTreeMap;

use super::request::{DesktopNotifyKind, DesktopNotifyTarget, NotifyRequest, NotifyTopic};
use super::text;
use crate::host::attention::AttentionEvent;
use crate::host::attention_inbox as inbox;

const TITLE_NOTICE: &str = "chat:osNotify.notice.title";
const BODY_NOTICE: &str = "chat:osNotify.notice.body";
/// 文案里的插值名。
const TEMPLATE_COUNT: &str = "count";
/// 合并组 tag，也是点击目标（不透明串，客户端打开通知中心）。
pub(super) const TAG_NOTICE: &str = "notice";
const TARGET_NOTICE: &str = "notice:";
/// 件数缺失或解析不了时按一条算。
const FALLBACK_COUNT: &str = "1";

pub(super) fn notice_pending(event: &AttentionEvent, locale: &str) -> NotifyRequest {
    let count = event
        .body_params
        .get(inbox::PARAM_COUNT)
        .filter(|value| value.parse::<u32>().is_ok_and(|n| n > 0))
        .map_or(FALLBACK_COUNT, String::as_str);
    let params = BTreeMap::from([(TEMPLATE_COUNT.to_owned(), count.to_owned())]);
    NotifyRequest {
        title: text::render(locale, TITLE_NOTICE, &params),
        body: text::render(locale, BODY_NOTICE, &params),
        target: Some(DesktopNotifyTarget::Conversation {
            id: TARGET_NOTICE.to_owned(),
        }),
        dedupe_key: Some(event.dedupe_key.clone()),
        kind: DesktopNotifyKind::ActionRequired,
        tag: Some(TAG_NOTICE.to_owned()),
        topic: Some(NotifyTopic::Action),
        title_key: Some(TITLE_NOTICE.to_owned()),
        body_key: Some(BODY_NOTICE.to_owned()),
        params,
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::attention_inbox::notice_pending as event;

    #[test]
    fn notice_says_only_the_count() {
        let request = notice_pending(&event(3, "n-1"), "zh-CN");
        assert_eq!(request.kind, DesktopNotifyKind::ActionRequired);
        assert_eq!(request.topic(), NotifyTopic::Action);
        assert_eq!(request.effective_tag(), Some(TAG_NOTICE));
        assert_eq!(request.dedupe_key.as_deref(), Some("notice:n-1"));
        assert_eq!(request.params[TEMPLATE_COUNT], "3");
        assert!(request.title.contains('3'), "{}", request.title);
        assert!(!request.background_only);

        let mut broken = event(0, "n-2");
        assert_eq!(notice_pending(&broken, "en-US").params[TEMPLATE_COUNT], "1");
        broken.body_params.clear();
        assert_eq!(notice_pending(&broken, "en-US").params[TEMPLATE_COUNT], "1");
    }
}
