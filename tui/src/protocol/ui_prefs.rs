//! 与图形版共用的界面偏好（宿主 `tui_bridge/protocol_ui_prefs.rs`）：方法名、推送名、能力串与字段名。
//! 改名两边一起改；两边各有一条单测钉住字面值。
//!
//! 现在只有一项「展开所有执行过程」：打开后所有轮次（含历史轮）的工具组默认展开；Ctrl+O 只临时切换，
//! 不写偏好。终端改了以后图形版要重开窗口才看得到。

/// 改一项界面偏好：`{key, value}` → `{expand_process_folds}`；宿主随后还会广播 [`UI_PREFS_CHANGED`]。
pub const UI_PREF_SET: &str = "settings.ui_pref.set";
/// 界面偏好变了：`data` 为 `{expand_process_folds}`（同 `hello.host.ui_prefs`）。
pub const UI_PREFS_CHANGED: &str = "ui_prefs_changed";
/// 宿主有 `settings.ui_pref.set`（两种宿主都列；必须明确列出才算有，见 `HostInfo::lists`）。
pub const CAPABILITY: &str = "settings.ui_prefs";

/// `hello` 里宿主信息的对象名（同 `protocol::host_info`）。
pub const HELLO_HOST: &str = "host";
/// `hello.host` 里的偏好快照对象；老宿主没有，按全关处理。
pub const UI_PREFS: &str = "ui_prefs";
/// 「展开所有执行过程」（布尔）：快照、应答、推送的字段名，也是 `settings.ui_pref.set` 的 `key` 取值。
pub const EXPAND_PROCESS_FOLDS: &str = "expand_process_folds";
/// `settings.ui_pref.set` 的参数名。
pub const KEY_PARAM: &str = "key";
pub const VALUE_PARAM: &str = "value";

#[cfg(test)]
mod tests {
    use super::*;

    /// 字面值钉死：宿主 `tui_bridge/ui_prefs_tests.rs` 有同样一条。
    #[test]
    fn wire_literals_match_the_host() {
        assert_eq!(UI_PREF_SET, "settings.ui_pref.set");
        assert_eq!(UI_PREFS_CHANGED, "ui_prefs_changed");
        assert_eq!(CAPABILITY, "settings.ui_prefs");
        assert_eq!(HELLO_HOST, "host");
        assert_eq!(UI_PREFS, "ui_prefs");
        assert_eq!(EXPAND_PROCESS_FOLDS, "expand_process_folds");
        assert_eq!(KEY_PARAM, "key");
        assert_eq!(VALUE_PARAM, "value");
    }
}
