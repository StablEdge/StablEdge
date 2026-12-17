//! 系统通知核心（方案 C：纯终端宿主 `stabledge-host` 也弹通知，口径同图形版）。
//!
//! - [`request`]：一条通知的形状（[`request::NotifyRequest`]）与投递结果（[`request::NotifyOutcome`]）；
//!   `DesktopNotifyTarget` / `DesktopNotifyKind` 也在这里，图形版命令原样再导出；
//! - [`dedupe`]：同一去重键 120 秒内只弹一次（图形版命令也用它）；
//! - [`policy`]：去重之后的统一闸门（开关、免打扰、节流、静音、隐私改写），设置读 `prefs`（图形版命令也用它）；
//!   隐私档再套企业上限 [`policy_cap`]（同步域 `policy` 拉来，取更严的一档）；
//! - `sink`：出口——系统通知先投，再交终端桥（`host_notify` → 桥事件 `notify` / `notify_retract`）
//!   与手机推送（只有接口）；
//! - `os`：系统通知。Windows 用终端版自己的 AUMID（`<应用标识>.terminal`，HKCU 登记，失败时退到
//!   开始菜单快捷方式）在主进程里弹 toast，点了不做事；Linux 走 D-Bus `org.freedesktop.Notifications`；
//!   macOS 不弹。没有桌面会话（SSH、服务会话、没有会话总线）时不弹，只记 `NOTIFY_NO_SESSION`；
//! - `triggers`：订宿主提醒事件（`host::attention`）发通知，只在纯终端宿主里起（[`spawn_headless`]）；
//!   收件类（新待办、渠道会话与来信）在 `triggers_inbox`，企业通知待处理（Q-314）在 `triggers_notice`，推到手机的同一套文字在 [`mobile_inbox`]（D9，两种宿主）；
//! - [`toast`] / `windows_toast`：toast XML 与身份、WinRT 发送与撤回（两种宿主共用）。
//!
//! 图形版的系统通知仍由前端经 `desktop_notify` 命令触发，行为不变。

pub(crate) mod dedupe;
pub(crate) mod mobile_inbox;
mod os;
pub(crate) mod policy;
pub mod policy_cap;
pub(crate) mod prefs;
pub(crate) mod request;
mod sink;
mod text;
pub(crate) mod toast;
mod triggers;
mod triggers_inbox;
mod triggers_notice;
#[cfg(target_os = "windows")]
pub(crate) mod windows_toast;

use std::time::Instant;

use request::{DesktopNotifyTarget, NotifyOutcome, NotifyRequest};
/// 宿主界面语言（手机投影的 `BridgeInput.locale` 也用它）。
pub(crate) use text::ui_locale;

/// 宿主事件：通知出口发给宿主内订阅方（`EmitTarget::Bridge`，不进任何 webview），
/// 终端桥按 [`OP_FIELD`] 转成 `notify` / `notify_retract`。
pub const HOST_NOTIFY: &str = "host_notify";
/// [`HOST_NOTIFY`] 负载里区分发送 / 撤回的字段与取值。
pub(crate) const OP_FIELD: &str = "op";
pub(crate) const OP_SHOW: &str = "show";
pub(crate) const OP_RETRACT: &str = "retract";

const LOG_TARGET: &str = "stabledge::notify";

/// `stabledge-host --unregister` 的退出码。
const UNREGISTER_OK: i32 = 0;
const UNREGISTER_FAILED: i32 = 1;

/// 去重、过闸门后按出口投一条（阻塞：Windows toast / D-Bus 调用都是同步的）。
/// 闸门不发时什么出口都不投；待办、消息例外，只给终端桥一条计数的（见 [`policy::screen`]）。
fn deliver_blocking(request: NotifyRequest) -> NotifyOutcome {
    if let Some(key) = request.dedupe_key.as_deref().filter(|key| !key.is_empty()) {
        if !dedupe::claim_dedupe_key(key, Instant::now()) {
            tracing::debug!(target: LOG_TARGET, key, "duplicate notification dropped");
            return NotifyOutcome {
                os_delivered: false,
                deduped: true,
            };
        }
    }
    let request = match policy::screen(request) {
        policy::Screened::Deliver(request) => request,
        policy::Screened::CountOnly(request) => return sink::route_count_only(&request),
        policy::Screened::Dropped => return NotifyOutcome::default(),
    };
    tracing::debug!(
        target: LOG_TARGET,
        tag = ?request.effective_tag(),
        category = request.kind.category(),
        quiet = request.quiet,
        background_only = request.background_only,
        "notify"
    );
    sink::route(&request)
}

/// 投一条通知；放进阻塞线程池跑，线程池不可用时什么都不做。
pub(crate) async fn deliver(request: NotifyRequest) -> NotifyOutcome {
    crate::runtime::spawn_blocking(move || deliver_blocking(request))
        .await
        .unwrap_or_default()
}

/// 按 tag 撤回一条（各出口都撤）；返回系统通知有没有撤回一条。
pub(crate) async fn retract(tag: String, target: Option<DesktopNotifyTarget>) -> bool {
    crate::runtime::spawn_blocking(move || sink::retract_all(&tag, target.as_ref()))
        .await
        .unwrap_or_default()
}

/// 纯终端宿主 `AppState` 就绪后调：准备系统通知（Windows 登记 AUMID），订提醒事件。
/// 图形版不起（它的通知由前端触发）。终端版自检（`--tui-self-check`）也不起：登记 AUMID 会写
/// 注册表和开始菜单快捷方式，自检只在隔离根里跑，不碰本机登记（解包到临时目录验包时尤其如此）。
pub(crate) fn spawn_headless() {
    if !crate::host::role::is_terminal_host() || crate::tui_bridge::is_self_check() {
        return;
    }
    os::prepare();
    triggers::spawn();
}

/// `stabledge-host --unregister`：删掉终端版登记的 AUMID 与开始菜单快捷方式，返回退出码。
pub(crate) fn unregister() -> i32 {
    match os::unregister() {
        Ok(()) => UNREGISTER_OK,
        Err(error) => {
            eprintln!("unregister failed: {error}");
            UNREGISTER_FAILED
        }
    }
}
