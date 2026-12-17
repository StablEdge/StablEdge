//! 宿主侧通知的文字：语言键与渲染。
//!
//! 键与图形版前端、手机离线推送（`mobile::push_watch`）同一套，渲染复用终端客户端 crate 的
//! `i18n`（嵌入的 `tui` / `chat` / `auth` / `kb` 语言包）。界面语言取 UI 偏好 `ui.locale`
//! （`system` 或缺失时取 OS 语言），与终端桥同源。

use std::collections::BTreeMap;

use stabledge_tui_client::i18n;

use super::request::{DesktopNotifyKind, NotifyRequest};

/// 语言键（`ns:key`）。
pub(crate) mod keys {
    /// 待审批的标题。
    pub const TITLE_APPROVAL: &str = "kb:channel.mobile.notify.approval";
    /// 提问的标题。
    pub const TITLE_QUESTION: &str = "kb:channel.mobile.notify.question";
    /// 一轮失败的标题。
    pub const TITLE_FAILED: &str = "kb:channel.mobile.notify.failed";
    /// 对话没有标题时的正文。
    pub const UNTITLED: &str = "kb:channel.mobile.notify.untitled";
    /// 终端版的应用名（Windows AUMID 的 DisplayName、Linux 通知的 app_name）。
    pub const APP_TITLE: &str = "tui:common.appTitle";
    /// 待处理通知的按钮（同图形版前端）。
    pub const ACTION_VIEW: &str = "chat:notify.action.view";
    pub const ACTION_DISMISS: &str = "chat:notify.action.dismiss";
}

/// 宿主界面语言（解析到支持的语言之一）。
pub(crate) fn ui_locale() -> &'static str {
    i18n::resolve_locale(&crate::plugin::window::web::title_i18n::current_tag(
        crate::host::try_app_state(),
    ))
}

/// 按 `locale` 渲染一个键；`params` 按 `{{name}}` 插值。
pub(crate) fn render(locale: &str, key: &str, params: &BTreeMap<String, String>) -> String {
    let pairs: Vec<(&str, &str)> = params
        .iter()
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    i18n::tf_in(locale, key, &pairs)
}

/// 待处理通知没给按钮文字时按界面语言补「查看 / 关闭」。Windows 的 reminder 卡片按钮留空时
/// 系统会显示自己的默认字（中文系统是「取消」），放在提醒上语义不对；已有的文字不覆盖。
pub(crate) fn with_action_labels(request: NotifyRequest) -> NotifyRequest {
    action_labels_in(request, ui_locale())
}

fn action_labels_in(mut request: NotifyRequest, locale: &str) -> NotifyRequest {
    if request.kind == DesktopNotifyKind::ActionRequired {
        let none = BTreeMap::new();
        request
            .view_label
            .get_or_insert_with(|| render(locale, keys::ACTION_VIEW, &none));
        request
            .dismiss_label
            .get_or_insert_with(|| render(locale, keys::ACTION_DISMISS, &none));
    }
    request
}

/// 终端版应用名（按宿主界面语言）。
pub(crate) fn app_title() -> String {
    render(ui_locale(), keys::APP_TITLE, &BTreeMap::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCALES: [&str; 2] = ["zh-CN", "en-US"];

    #[test]
    fn every_key_has_zh_and_en_text() {
        let all = [
            keys::TITLE_APPROVAL,
            keys::TITLE_QUESTION,
            keys::TITLE_FAILED,
            keys::UNTITLED,
            keys::APP_TITLE,
            keys::ACTION_VIEW,
            keys::ACTION_DISMISS,
        ];
        for locale in LOCALES {
            for key in all {
                let text = render(locale, key, &BTreeMap::new());
                assert_ne!(text, key, "missing {locale} text for {key}");
                assert!(!text.is_empty());
            }
        }
    }

    #[test]
    fn action_required_gets_view_and_dismiss_labels() {
        let action = NotifyRequest {
            kind: DesktopNotifyKind::ActionRequired,
            ..Default::default()
        };
        let labeled = action_labels_in(action.clone(), "zh-CN");
        assert_eq!(labeled.view_label.as_deref(), Some("查看"));
        assert_eq!(labeled.dismiss_label.as_deref(), Some("关闭"));

        let preset = NotifyRequest {
            dismiss_label: Some("稍后".into()),
            ..action
        };
        let kept = action_labels_in(preset, "en-US");
        assert_eq!(kept.view_label.as_deref(), Some("View"));
        assert_eq!(kept.dismiss_label.as_deref(), Some("稍后"));

        let info = NotifyRequest {
            kind: DesktopNotifyKind::Info,
            ..Default::default()
        };
        let info = action_labels_in(info, "zh-CN");
        assert!(info.view_label.is_none() && info.dismiss_label.is_none());
    }

    #[test]
    fn app_title_renders_per_locale() {
        assert_eq!(
            render("zh-CN", keys::APP_TITLE, &BTreeMap::new()),
            "StablEdge 终端版"
        );
        assert_eq!(
            render("en-US", keys::APP_TITLE, &BTreeMap::new()),
            "StablEdge Terminal"
        );
    }
}
