//! Windows toast（纯终端宿主）：用终端版自己的 AUMID（[`super::aumid`]）在主进程里发与撤回。
//!
//! 内容与身份同图形版（`notify::toast`）：待处理的常驻、带系统「关闭」按钮；纯信息约 25 秒收起。
//! 终端版没有可拉回的窗口，所以不带「查看」按钮，点卡片什么都不做。

use super::aumid;
use crate::notify::request::{DesktopNotifyTarget, NotifyRequest};
use crate::notify::{toast, windows_toast, LOG_TARGET};

/// 启动时先登记 AUMID（结果缓存，第一条通知不再等注册表）。
pub(super) fn prepare() {
    let _ = aumid::ensure();
}

/// 弹一条 toast；AUMID 没登记上（注册表与快捷方式都失败）时不弹，交给终端桥。
pub(super) fn show(request: &NotifyRequest) -> bool {
    let Some(app_id) = aumid::ensure() else {
        return false;
    };
    let spec = toast::build_toast(request);
    match windows_toast::show_toast(&app_id, &spec, || {}) {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, %error, "terminal toast failed");
            false
        }
    }
}

/// 从屏幕与通知中心撤回；通知已不在（用户点掉、本就没弹）时返回 false。
pub(super) fn retract(tag: &str, target: Option<&DesktopNotifyTarget>) -> bool {
    let Some(identity) = toast::toast_identity(Some(tag), target) else {
        return false;
    };
    match windows_toast::remove_toast(&aumid::app_id(), &identity) {
        Ok(()) => true,
        Err(error) => {
            tracing::debug!(target: LOG_TARGET, %error, "terminal toast retract skipped");
            false
        }
    }
}

/// 删掉 AUMID 登记与开始菜单快捷方式。
pub(super) fn unregister() -> Result<(), String> {
    aumid::unregister()
}
