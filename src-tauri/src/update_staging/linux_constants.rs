//! Linux 应用内更新（deb、rpm 交给 `stabledge-update-helper` 安装）用到的常量。
//!
//! 调用参数、退出码、结果里的字段名和小程序（`src-tauri/update-helper/`）是一份契约：
//! 小程序那边只加不改，这边照它的 `constants.rs`、`report.rs` 抄，改之前先看那两个文件。
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

// ---- 包文件 ----
// 包类型、更新通道和本机修订号两种宿主都要，在 `crate::package_identity`。

/// 落盘时的扩展名：小程序不看扩展名，只为人在目录里认得出来。
pub(crate) const DEB_EXTENSION: &str = ".deb";
pub(crate) const RPM_EXTENSION: &str = ".rpm";
/// 两种包的文件头，和小程序的 `DEB_MAGIC` / `RPM_MAGIC` 一致。下载下来的字节先在宿主这里认一次：
/// 同一把密钥也签 Windows 包，清单配错时不必等到授权框弹出来以后才由小程序拒绝。
pub(crate) const DEB_MAGIC: &[u8] = b"!<arch>\n";
pub(crate) const RPM_MAGIC: &[u8] = &[0xED, 0xAB, 0xEE, 0xDB];

// ---- 修订号 ----

/// Linux 清单里修订号的字段名（范围和本机修订号在 `crate::package_identity`）。
pub(crate) const MANIFEST_REVISION_FIELD: &str = "revision";

// ---- 小程序的调用方式 ----

/// 小程序装在这里（root，755）。不在就是这个构建没开更新，直接答「不支持应用内安装」。
pub(crate) const HELPER_PATH: &str = crate::linux_package_layout::UPDATE_HELPER;
pub(crate) const HELPER_SUBCOMMAND: &str = "install";
pub(crate) const HELPER_OPT_PACKAGE: &str = "--package";
pub(crate) const HELPER_OPT_SIGNATURE: &str = "--signature";

// ---- 小程序的结果（`report.rs` 的契约） ----

/// 那一行 JSON 的格式版本，和字段名。
pub(crate) const REPORT_SCHEMA_VERSION: u64 = 1;
pub(crate) const REPORT_FIELD_VERSION: &str = "v";
pub(crate) const REPORT_FIELD_CODE: &str = "code";
pub(crate) const REPORT_FIELD_DETAIL: &str = "detail";

/// 小程序的退出码（也是 JSON 的 `code`）。表只加不改；不认识的码按「其他错误」处理。
pub(crate) const HELPER_OK: i64 = 0;
pub(crate) const HELPER_BAD_REQUEST: i64 = 10;
pub(crate) const HELPER_BAD_SIGNATURE: i64 = 11;
pub(crate) const HELPER_BAD_PACKAGE: i64 = 12;
pub(crate) const HELPER_NOT_NEWER: i64 = 13;
pub(crate) const HELPER_BAD_SYSTEM_STATE: i64 = 14;
pub(crate) const HELPER_UNKNOWN_KEY: i64 = 15;
pub(crate) const HELPER_PACKAGE_HELD: i64 = 16;
pub(crate) const HELPER_PKG_MANAGER_BUSY: i64 = 20;
pub(crate) const HELPER_INSTALL_FAILED: i64 = 21;
pub(crate) const HELPER_NO_SPACE: i64 = 22;
pub(crate) const HELPER_INSTALL_INCOMPLETE: i64 = 23;
pub(crate) const HELPER_ALREADY_RUNNING: i64 = 30;

/// pkexec 自己的退出码：用户在授权框点了取消；没有权限、授权出错或系统里没有授权代理。
/// 只在小程序没写出结果时才看它们（小程序的码和它们不重叠）。
pub(crate) const PKEXEC_CANCELLED: i32 = 126;
pub(crate) const PKEXEC_NOT_AUTHORIZED: i32 = 127;

/// 结果里 `detail` 最多保留这么多字符，和小程序的 `DETAIL_MAX_CHARS` 一致；
/// 小程序的标准错误记日志时也截到这么长。
pub(crate) const DETAIL_MAX_CHARS: usize = 2000;

// ---- 落盘 ----

/// 应用缓存目录下 `updates/` 的权限：只有当前用户进得去。小程序要求包的属主是发起人。
pub(crate) const STAGING_DIR_MODE: u32 = 0o700;
/// 包文件的权限。
pub(crate) const PACKAGE_FILE_MODE: u32 = 0o600;
