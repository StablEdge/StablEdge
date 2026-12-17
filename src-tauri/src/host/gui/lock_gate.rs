//! 图形版拿不到宿主锁时的让位（方案 C 第 2 步）：按拿锁方的形态弹说明框，用户关掉后以
//! `HOST_EXIT_LOCKED`（75）退出。
//!
//! 两个入口，都在 `app_lifecycle::setup::setup_app` 里、`AppState` 初始化之前：
//!
//! - [`super::yield_to_terminal_host`]：开会话**之前**只读探一下锁，纯终端宿主 `stabledge-host`
//!   拿着就直接让位——它不会自己退出，不必等；也不能先开会话，否则会改写它正在用的会话标记；
//! - [`super::attach_at_startup`]：开会话之后正式拿锁（可能同步等最多 10 秒，理由见 `host::lock`），
//!   还是被拿着就让位。
//!
//! 文案按宿主界面语言渲染（`tui` 语言包的 `bridge` 组，同 `tui_bridge::handoff`）。无窗口启动
//! （`--headless`、终端版内嵌宿主）不弹框，只记日志后退出：没有窗口的进程弹框没人看得到出处。

use stabledge_storage_locator::{HostKind, HostLockInfo, LockBody, HOST_EXIT_LOCKED};
use tauri::AppHandle;

use super::super::constants::HOST_LOG_TARGET;
use crate::crash::ExitReason;

/// 说明框标题。
const TITLE_KEY: &str = "tui:bridge.hostLockTitle";
/// 拿锁的是纯终端宿主（或正文读不懂）：让用户 `{{cli}} --stop-host`（命令名由客户端 i18n 自动填，
/// 见 `stabledge_tui_client::i18n::tf_in`）。
const TERMINAL_HOST_KEY: &str = "tui:bridge.hostLockTerminalHost";
/// 拿锁的是图形版（含 `--headless` 与终端版内嵌宿主）：切到已打开的窗口或先 `/quit`。
const DESKTOP_KEY: &str = "tui:bridge.hostLockDesktop";

/// 说明框正文选哪一句。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HolderNotice {
    TerminalHost,
    Desktop,
}

/// 按锁文件正文选正文：记着图形版的是 [`HolderNotice::Desktop`]；纯终端宿主与读不懂的正文都按
/// 纯终端宿主提示（图形版的单实例插件早就把第二个图形版拦下了，走到这里多半是纯终端宿主）。
pub fn notice_for(holder: &LockBody) -> HolderNotice {
    match holder {
        LockBody::Known(HostLockInfo {
            kind: HostKind::Gui,
            ..
        }) => HolderNotice::Desktop,
        LockBody::Known(HostLockInfo {
            kind: HostKind::Host,
            ..
        })
        | LockBody::Unknown => HolderNotice::TerminalHost,
    }
}

/// 正文的语言键。
pub fn body_key(notice: HolderNotice) -> &'static str {
    match notice {
        HolderNotice::TerminalHost => TERMINAL_HOST_KEY,
        HolderNotice::Desktop => DESKTOP_KEY,
    }
}

/// 让位：弹说明框（无窗口启动时不弹），然后以 75 退出。调用方随即从 setup 返回、不再往下走。
pub fn refuse(app: &AppHandle, holder: &LockBody) {
    let notice = notice_for(holder);
    tracing::error!(target: HOST_LOG_TARGET, ?notice, code = HOST_EXIT_LOCKED, "another host holds the host lock; exiting");
    crate::crash::set_exit_intent(ExitReason::UserExit);
    let app = app.clone();
    if crate::tui_bridge::headless_requested() {
        crate::runtime::spawn_background(async move { app.exit(HOST_EXIT_LOCKED) });
        return;
    }
    let title = crate::tui_bridge::render_text(TITLE_KEY, &[]);
    let body = crate::tui_bridge::render_text(body_key(notice), &[]);
    crate::runtime::spawn_background(async move {
        use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
        let exit_app = app.clone();
        app.dialog()
            .message(body)
            .title(title)
            .kind(MessageDialogKind::Warning)
            .show(move |_| exit_app.exit(HOST_EXIT_LOCKED));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn known(kind: HostKind) -> LockBody {
        LockBody::Known(HostLockInfo {
            pid: 42,
            kind,
            schema: 1,
        })
    }

    #[test]
    fn holder_kind_picks_the_notice_key() {
        assert_eq!(
            body_key(notice_for(&known(HostKind::Host))),
            TERMINAL_HOST_KEY
        );
        assert_eq!(body_key(notice_for(&LockBody::Unknown)), TERMINAL_HOST_KEY);
        assert_eq!(body_key(notice_for(&known(HostKind::Gui))), DESKTOP_KEY);
    }

    #[test]
    fn notice_keys_live_in_the_tui_bridge_group() {
        for key in [TITLE_KEY, TERMINAL_HOST_KEY, DESKTOP_KEY] {
            assert!(key.starts_with("tui:bridge."), "{key}");
        }
    }
}
