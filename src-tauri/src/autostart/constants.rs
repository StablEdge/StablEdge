//! 开机启动项的跨组件契约常量。
//!
//! **安装器外壳（`installer/`）写同一项，格式必须一致**：值名、键路径、命令行
//! 拼法任何一处改动都要同步安装器，否则安装器写入的项在 App 里读不到 / 被当成
//! 路径漂移反复改写。Tauri NSIS 卸载模板按产品名删除同名 Run 值，所以值名必须
//! 等于产品名。

/// 由开机启动拉起时附加的命令行参数：主窗口不显示，只驻留托盘。
pub const AUTOSTART_ARG: &str = "--autostart";

/// `HKCU\<RUN_KEY>` 下的值名；固定为产品名，与安装器、NSIS 卸载模板一致。
pub const RUN_VALUE_NAME: &str = crate::product::PRODUCT_DIR;

/// 纯终端宿主 `stabledge-host` 自己那一项的值名后缀（方案 C 支10b N22）：值名 = 产品名（数据目录名
/// `stabledge_storage_locator::DATA_DIR_NAME`）+ 本后缀，与 NSIS 卸载宏里的 `${PRODUCTNAME}TerminalHost`
/// 一致，正式版与内部版各用各的值。默认不写，用户在终端 `/settings autostart on` 才写。
pub const TERMINAL_HOST_RUN_VALUE_SUFFIX: &str = "TerminalHost";

/// 当前用户开机启动项所在键（相对 `HKEY_CURRENT_USER`）。
pub const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

/// 任务管理器「启动应用」启用 / 禁用标记所在键（相对 `HKEY_CURRENT_USER`）。
/// 值为 REG_BINARY，首字节为奇数（如 0x03）表示用户已禁用。
pub const STARTUP_APPROVED_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

/// StartupApproved 首字节最低位：置位即禁用。
pub const APPROVED_DISABLED_BIT: u8 = 0x01;

/// `settings_changed{section: "autostart"}` 的字段名（与 `AutostartStatus` 和桥应答的字段一致，测试对齐）：
/// 本进程那一项总报；打开时顺带关掉了另一项再报另一项。
pub const CHANGED_FIELD_ENABLED: &str = "enabled";
pub const CHANGED_FIELD_OTHER_ENABLED: &str = "other_enabled";
