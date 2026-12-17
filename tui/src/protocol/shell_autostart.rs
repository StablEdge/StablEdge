//! 终端里能改的两项设置（方案 C 支10b）：默认终端 shell（N18）与开机自启（N22）。字面值逐字照抄
//! 宿主 `tui_bridge/protocol_settings.rs`；能力串宿主必须明确列出才算有（老宿主没有这些方法）。

/// 方法名。
pub mod methods {
    pub const DEFAULT_SHELL_GET: &str = "settings.default_shell.get";
    pub const DEFAULT_SHELL_SET: &str = "settings.default_shell.set";
    pub const AUTOSTART_GET: &str = "settings.autostart.get";
    pub const AUTOSTART_SET: &str = "settings.autostart.set";
}

/// `hello.host.capabilities` 里的能力串。
pub mod capabilities {
    pub const DEFAULT_SHELL: &str = "settings.default_shell";
    /// 只有纯终端宿主列（按 Q-270 用户已定：默认关，这里可以打开）。
    pub const AUTOSTART: &str = "settings.autostart";
}

/// 请求与应答字段名。
pub mod fields {
    pub const KIND: &str = "kind";
    pub const KINDS: &str = "kinds";
    pub const COMMAND_LINES: &str = "command_lines";
    pub const EDITABLE: &str = "editable";
    pub const ENABLED: &str = "enabled";
    pub const SUPPORTED: &str = "supported";
    /// 图形版的自启项现在开着。
    pub const OTHER_ENABLED: &str = "other_enabled";
    /// 这次打开顺带关掉了图形版的自启项（两个宿主互斥）。
    pub const OTHER_DISABLED: &str = "other_disabled";
}

/// shell 取值（同时是 `command_lines` 里的键）。
pub mod kinds {
    pub const POWER_SHELL: &str = "power_shell";
    pub const CMD: &str = "cmd";
}
