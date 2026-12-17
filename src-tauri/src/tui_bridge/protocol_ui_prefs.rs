//! 界面偏好（与图形版共用的 UI 偏好）的桥协议常量：方法名、推送名、能力串、字段名与偏好表里的键。
//! 实现在 `ui_prefs.rs`（读、推送、换账号重算）与 `ui_prefs_set.rs`（写）。客户端
//! （`tui/src/protocol/ui_prefs.rs`）有同名常量，改名要两边一起改；两边各有一条单测钉住字面值。
//!
//! 现在只有一项「展开所有执行过程」：图形版设置里的开关，按账号存在 UI 偏好表的
//! `chat.expandProcessFolds`（值 `"1"` / `"0"`，缺失按关）。打开后所有轮次（含历史轮）的执行过程 / 工具组
//! 默认展开；手动收起只是临时的，不写偏好。
//!
//! 已知限制：终端改了以后，图形版要重开窗口才看得到（图形版前端暂不监听这项偏好的变化）。

/// 方法名。
pub(super) mod methods {
    /// 改一项界面偏好：`{key, value}` → `{expand_process_folds}`，随即广播 `ui_prefs_changed`。`key` 只认 `expand_process_folds`（对应偏好表的 `chat.expandProcessFolds`），`value` 必须是布尔，宿主只写 `"1"` / `"0"`；写之前拿账号写入守卫。两种宿主都支持，宿主列 `settings.ui_prefs`。`key` 不在白名单或 `value` 不是布尔回 `TUI_BRIDGE_BAD_REQUEST`（`params.name` 为 `key` / `value`），签不出账号作用域令牌回 `TUI_BRIDGE_NOT_READY`，写偏好失败回 `UI_PREF_WRITE_FAILED` 等 `UI_PREF_*`。终端改了以后图形版要重开窗口才看得到。
    pub const UI_PREF_SET: &str = "settings.ui_pref.set";
}

/// 推送名。
pub(super) mod events {
    /// 界面偏好变了（图形版设置里改、终端 `settings.ui_pref.set`、换账号后重新读出的值不同）：`data` 为 `{expand_process_folds}`（同 `hello.host.ui_prefs`），广播；客户端据此改工具组的默认展开状态（含已显示的历史轮），手动展开 / 收起只是临时的。
    pub const UI_PREFS_CHANGED: &str = "ui_prefs_changed";
}

/// `hello.host.capabilities` 里追加的能力串：列出来的才支持 `settings.ui_pref.set`。两种宿主都列。
pub(super) mod capabilities {
    pub const UI_PREFS: &str = "settings.ui_prefs";
}

/// 请求参数、应答与推送的字段名。
pub(super) mod fields {
    /// `hello.host` 里的偏好快照对象：`{expand_process_folds}`；老宿主没有，客户端按全关处理。
    pub const UI_PREFS: &str = "ui_prefs";
    /// 「展开所有执行过程」（布尔）：快照、应答、推送里的字段名，也是 `settings.ui_pref.set` 的 `key` 取值。
    pub const EXPAND_PROCESS_FOLDS: &str = "expand_process_folds";
    /// `settings.ui_pref.set` 的参数名。
    pub const KEY: &str = "key";
    pub const VALUE: &str = "value";
}

/// UI 偏好表（`commands/ui_preferences.rs`）里的键与取值，与图形版前端一致。
pub(super) mod prefs {
    /// 「展开所有执行过程」。
    pub const EXPAND_PROCESS_FOLDS: &str = "chat.expandProcessFolds";
    /// 开；其余取值（含缺失）一律按关。
    pub const ON: &str = "1";
    /// 关。
    pub const OFF: &str = "0";
}
