//! 界面进程反复崩溃、放弃自动重载时的宿主原生提示框（经 tauri 对话框插件，不分平台）。
//!
//! 为什么是原生提示框：界面进程已经没了，前端什么都显示不了；窗口又是透明的，只剩一块
//! 看不见、点不到的窗口。提示框给两条出路，都会结束这种看不见的状态：
//! - 「重启应用」：与 `app_relaunch` 同一出口（先落结束记录再 `restart`），整套 WebView 重建；
//! - 「退出」，或直接关掉提示框：按用户退出处理。
//!
//! 文案按界面语言取值，解析规则与网页窗口标题相同（`plugin::window::web::title_i18n`）。
// Windows、Linux 各有薄层在用；别的平台只有测试在用这些项。
#![cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use super::renderer_crash::{give_up_detail, CRASH_GIVE_UP_REASON};
use crate::commands::window_close_policy::exit_with;
use crate::crash::{end_session, exit_intent, record_event, ExitReason};
use crate::plugin::window::web::title_i18n::{self, TitleLocale};
use crate::state::AppState;

const LOG_TARGET: &str = "stabledge::renderer_crash";
/// 选「重启应用」时的会话结束原因。
const RESTART_REASON: ExitReason = ExitReason::Relaunch;
/// 选「退出」或关掉提示框时的会话结束原因。
const QUIT_REASON: ExitReason = ExitReason::UserExit;

// 标题与正文是模板：`{app}` 在弹框时换成品牌显示名（`brand::with_display_name`）。
const TITLE_ZH_CN: &str = "{app} 界面无法显示";
const MESSAGE_ZH_CN: &str =
    "{app} 的界面进程反复崩溃，自动恢复没有成功，窗口暂时无法显示。\n\n可以重启应用再试，或者退出。";
const RESTART_ZH_CN: &str = "重启应用";
const QUIT_ZH_CN: &str = "退出";

const TITLE_EN_US: &str = "{app} can't display its window";
const MESSAGE_EN_US: &str = "The {app} interface process keeps crashing and automatic recovery failed, so the window can't be shown.\n\nRestart the app to try again, or quit.";
const RESTART_EN_US: &str = "Restart app";
const QUIT_EN_US: &str = "Quit";

/// 浏览器进程退出时所有工作区窗口会同时报失败：整个进程只弹一次。
static NOTICE_SHOWN: AtomicBool = AtomicBool::new(false);

/// 提示框文案。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct CrashNoticeText {
    pub title: &'static str,
    pub message: &'static str,
    pub restart: &'static str,
    pub quit: &'static str,
}

const ZH_CN: CrashNoticeText = CrashNoticeText {
    title: TITLE_ZH_CN,
    message: MESSAGE_ZH_CN,
    restart: RESTART_ZH_CN,
    quit: QUIT_ZH_CN,
};

const EN_US: CrashNoticeText = CrashNoticeText {
    title: TITLE_EN_US,
    message: MESSAGE_EN_US,
    restart: RESTART_EN_US,
    quit: QUIT_EN_US,
};

pub(super) fn notice_text(locale: TitleLocale) -> CrashNoticeText {
    match locale {
        TitleLocale::ZhCn => ZH_CN,
        // zh-TW / ja-JP 尚未翻译，先按宿主文案的通用规则回退 en-US。
        TitleLocale::ZhTw | TitleLocale::JaJp | TitleLocale::EnUs => EN_US,
    }
}

/// 判定为放弃重载：记事件、写 error 日志，弹一次原生提示框。`failure_kind` 是平台事件名。
///
/// 调用方可能在 WebView 的 UI 线程回调里：提示框换到异步任务里弹，不在回调内同步等待。
pub(super) fn give_up<R: Runtime>(app: &AppHandle<R>, failure_kind: &str, label: &str) {
    let detail = give_up_detail(failure_kind, label);
    tracing::error!(target: LOG_TARGET, %detail, "renderer keeps failing; auto-reload given up");
    record_event(CRASH_GIVE_UP_REASON, Some(&detail));
    // 应用正在退出时 WebView 跟着结束，不算需要提示的崩溃。
    if let Some(reason) = exit_intent() {
        tracing::info!(target: LOG_TARGET, ?reason, "app exiting; crash notice skipped");
        return;
    }
    if NOTICE_SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let label = label.to_owned();
    crate::runtime::spawn_background(async move { show_notice(&app, &label) });
}

fn show_notice<R: Runtime>(app: &AppHandle<R>, label: &str) {
    let state = app.try_state::<AppState>();
    let text = notice_text(title_i18n::current(state.as_deref()));
    let mut dialog = app
        .dialog()
        .message(crate::brand::with_display_name(text.message))
        .title(crate::brand::with_display_name(text.title))
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom(
            text.restart.to_string(),
            text.quit.to_string(),
        ));
    // 窗口还显示着（只是透明）就挂在它上面居中；已隐藏到托盘时不挂，提示框自带任务栏按钮。
    let visible_parent = app
        .get_window(label)
        .filter(|window| window.is_visible().unwrap_or(false));
    if let Some(window) = &visible_parent {
        dialog = dialog.parent(window);
    }
    let app = app.clone();
    dialog.show(move |restart| {
        if restart {
            tracing::warn!(target: LOG_TARGET, "user chose restart after renderer crash");
            end_session(RESTART_REASON);
            app.restart();
        } else {
            tracing::warn!(target: LOG_TARGET, "user chose quit after renderer crash");
            exit_with(&app, QUIT_REASON);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simplified_chinese_and_english_have_their_own_text() {
        let zh = notice_text(TitleLocale::ZhCn);
        assert_eq!(zh.restart, "重启应用");
        assert_eq!(zh.quit, "退出");
        let en = notice_text(TitleLocale::EnUs);
        assert_eq!(en.restart, "Restart app");
        assert_eq!(en.quit, "Quit");
    }

    #[test]
    fn untranslated_locales_fall_back_to_english() {
        assert_eq!(notice_text(TitleLocale::ZhTw), EN_US);
        assert_eq!(notice_text(TitleLocale::JaJp), EN_US);
    }

    #[test]
    fn default_brand_renders_the_original_wording() {
        use crate::brand::with_display_name as render;
        let zh = notice_text(TitleLocale::ZhCn);
        assert_eq!(render(zh.title), "StablEdge 界面无法显示");
        assert!(render(zh.message).starts_with("StablEdge 的界面进程反复崩溃"));
        let en = notice_text(TitleLocale::EnUs);
        assert_eq!(render(en.title), "StablEdge can't display its window");
        assert!(render(en.message).starts_with("The StablEdge interface process"));
    }

    #[test]
    fn every_text_is_filled() {
        for text in [ZH_CN, EN_US] {
            for value in [text.title, text.message, text.restart, text.quit] {
                assert!(!value.trim().is_empty());
            }
        }
    }
}
