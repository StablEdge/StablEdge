//! 写后通知 `settings_changed`（照 `tui_bridge::locale::on_preference_set` 的做法）：写入函数成功后，
//! 不论图形版命令还是终端方法发起，都调 [`changed`]，由它向两端各推一份。
//!
//! - 图形版窗口：`HostContext::emit`，设置页和相关 store 收到后重读；
//! - 终端：`tui_bridge` 的广播，打开着的设置面板重读。
//!
//! 载荷 `{section, fields, initiator}` 不带值：让对方自己重读，值的形状和权限不用在事件里再写一份，
//! 日志里也不会出现提示词正文之类的内容。发不出去只记 warn，不影响已经落盘的写入。

use serde_json::{json, Value};

use super::{SettingsInitiator, LOG_TARGET};
use crate::host::context::HostContext;
// 图形版事件名登记在 `ipc::constants`（进 codegen），桥事件名在桥协议里；两边同名，测试里对齐。
use crate::ipc::constants::events::SETTINGS_CHANGED as GUI_SETTINGS_CHANGED;

/// 载荷字段名（与 `docs/桥协议.md` 的事件说明一致）。
pub(crate) const FIELD_SECTION: &str = "section";
pub(crate) const FIELD_FIELDS: &str = "fields";
pub(crate) const FIELD_INITIATOR: &str = "initiator";

/// `settings_changed` 的载荷。
pub(crate) fn payload(section: &str, fields: &[&str], initiator: SettingsInitiator) -> Value {
    json!({
        FIELD_SECTION: section,
        FIELD_FIELDS: fields,
        FIELD_INITIATOR: initiator.as_str(),
    })
}

/// `section` 的 `fields` 改好了：发给图形版窗口和所有终端。`fields` 是字段名，不是值。
pub(crate) fn changed(
    ctx: &HostContext,
    section: &str,
    fields: &[&str],
    initiator: SettingsInitiator,
) {
    let data = payload(section, fields, initiator);
    if let Err(error) = ctx.emit(GUI_SETTINGS_CHANGED, data.clone()) {
        tracing::warn!(target: LOG_TARGET, section, %error, "settings_changed emit failed");
    }
    crate::tui_bridge::settings_write::publish_settings_changed(data);
}

/// 同 [`changed`]，给手上没有 `HostContext` 的写入函数用（默认 shell、开机自启、Agent 浏览器与保管箱：
/// 它们的调用方是图形版命令和终端桥两头，签名里不带上下文）。取进程级上下文；还没注册（启动早期、单测）
/// 时只记 debug，不影响已经落盘的写入。
pub(crate) fn changed_in_host(section: &str, fields: &[&str], initiator: SettingsInitiator) {
    match crate::host::context() {
        Ok(ctx) => changed(ctx, section, fields, initiator),
        Err(error) => {
            tracing::debug!(target: LOG_TARGET, section, %error, "settings_changed skipped: no host context");
        }
    }
}

#[cfg(test)]
#[path = "notify_tests.rs"]
mod tests;
