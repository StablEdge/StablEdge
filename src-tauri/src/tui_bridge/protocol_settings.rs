//! 只读设置与诊断的桥协议常量：方法名、`hello.host.capabilities` 里追加的能力串、错误码。
//! 实现在 `settings.rs`。客户端（`tui/src/protocol.rs`）有同名常量，改名要两边一起改。
//!
//! 除默认终端 shell 与开机自启（支10b N18 / N22，实现在 `settings_shell.rs` / `settings_autostart.rs`）外
//! 全部只读或只写日志包：终端里改不了的设置只给看，改动仍去图形版（客户端 `/settings` 列清单）。

/// 方法名。
pub mod methods {
    /// 上一次退出的情况：`{}` → `{previous: {kind, reason, at, version} | null, abnormal, incidents: [{reason, at}]}`；不带调用栈、位置、线程名与附加说明。
    pub const DIAG_LAST_EXIT: &str = "diag.last_exit";
    /// 在宿主本机写一个日志包：`{dir?}` → `{path, files, total_bytes, truncated}`。`dir` 须是已存在的绝对路径目录，不给就放 `<日志目录>/bundles`；只收白名单里的日志并脱敏，不联网、不上传。
    pub const DIAG_LOG_BUNDLE: &str = "diag.log_bundle";
    /// 安全相关设置的只读快照：`{thread_id?}` → `{confirmation_enabled, approval_timeout_seconds, untimed_card_categories, access_scope: {global, effective, source}, terminal_logs_readable, cli_unattended_profile}`；sidecar 没就绪时前三项为 `null`。`cli_unattended_profile`（1.9.0 起追加，老宿主没有）是命令行 `turn.send.unattended` 一轮最多到哪一档：`read-only`（缺省）/ `workspace-write` / `full`。
    pub const SETTINGS_SAFETY: &str = "settings.safety";
    /// 默认终端 shell（能力 `settings.default_shell`）：`{}` → `{kind, kinds, command_lines: {power_shell, cmd}, editable}`；规则同图形版「系统与插件 › 默认终端」，旧版默认命令行按新默认显示；非 Windows 下 `kinds=["bash"]`、`editable=false`。
    pub const DEFAULT_SHELL_GET: &str = "settings.default_shell.get";
    /// 改默认终端 shell：`{kind?, command_lines?: {power_shell?, cmd?}}` → 同 `settings.default_shell.get`。`kind` 只收 `power_shell` / `cmd`；命令行去首尾空白，空串恢复默认。有一项不合法就一项都不写；写完向图形版前端推 `ui_pref_changed`。非 Windows 回 `TUI_BRIDGE_UNSUPPORTED`。
    pub const DEFAULT_SHELL_SET: &str = "settings.default_shell.set";
    /// 纯终端宿主的开机自启（能力 `settings.autostart`，只有纯终端宿主列）：`{}` → `{supported, enabled, scope: "host", other_enabled}`；`other_enabled` 是图形版的自启项开着（只读）。默认关。
    pub const AUTOSTART_GET: &str = "settings.autostart.get";
    /// 开关纯终端宿主的开机自启：`{enabled}` → 同 `settings.autostart.get`，另带 `other_disabled`。两个宿主的自启项互斥：打开时顺带关掉图形版的（关掉了 `other_disabled=true`，客户端提示一句）。不支持的平台回 `AUTOSTART_UNSUPPORTED`；图形版宿主回 `TUI_BRIDGE_UNSUPPORTED`。
    pub const AUTOSTART_SET: &str = "settings.autostart.set";
}

/// `hello.host.capabilities` 里追加的能力串：列出来的才支持（与方法名同名）。
pub mod capabilities {
    use super::methods;

    /// 宿主一律追加的能力串。
    pub const STATIC: [&str; 3] = [
        methods::DIAG_LAST_EXIT,
        methods::DIAG_LOG_BUNDLE,
        methods::SETTINGS_SAFETY,
    ];
    /// 默认终端 shell 的读与改（两种宿主都列）。
    pub const DEFAULT_SHELL: &str = "settings.default_shell";
    /// 纯终端宿主的开机自启（只有纯终端宿主列；图形版的自启在图形版设置里）。
    pub const AUTOSTART: &str = "settings.autostart";
}

/// 本组方法自己的错误码；写包失败沿用诊断域的 `DIAG_BUNDLE_WRITE_FAILED`。
pub mod codes {
    /// `diag.log_bundle` 的 `dir` 不是已存在的绝对路径目录（`stabledge-host --log-bundle` 也用它）。
    /// 处理：把 `message` 给用户看，让用户换一个已存在的目录再试；不要原样重试。
    pub const DIAG_DIR_INVALID: &str = "TUI_BRIDGE_DIAG_DIR_INVALID";
    /// 宿主还没准备好账号数据（`AppState` 未就绪），读不了设置。
    /// 处理：提示稍后再试；登录完成后再查。
    pub const SETTINGS_UNAVAILABLE: &str = "TUI_BRIDGE_SETTINGS_UNAVAILABLE";
}

/// 参数与应答字段名。
pub mod fields {
    pub const DIR: &str = "dir";
    pub const THREAD_ID: &str = "thread_id";
    /// 默认终端 shell 的参数（应答字段由 `terminal::default_shell_core::DefaultShellView` 序列化）。
    pub const KIND: &str = "kind";
    pub const COMMAND_LINES: &str = "command_lines";
    pub const POWER_SHELL: &str = "power_shell";
    pub const CMD: &str = "cmd";
    /// 不合法的是哪个参数（`TUI_BRIDGE_SETTINGS_INVALID` 附带，码见 `protocol_settings_write.rs`）。
    pub const FIELD: &str = "field";
    /// 开机自启的参数与应答字段。
    pub const ENABLED: &str = "enabled";
    pub const SUPPORTED: &str = "supported";
    pub const SCOPE: &str = "scope";
    pub const OTHER_ENABLED: &str = "other_enabled";
    pub const OTHER_DISABLED: &str = "other_disabled";
}
