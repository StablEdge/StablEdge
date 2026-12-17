//! 运行环境信息：操作系统名称 / 版本（含 Windows build 号）、CPU 架构、构建渠道。
//! 错误报告（`app_version_info`）与日志包的 `environment.json` 共用。

use serde::Serialize;

#[cfg(target_os = "macos")]
use super::constants::{MACOS_PRODUCT_VERSION_KEY, MACOS_VERSION_PLIST, OS_NAME_MACOS};
#[cfg(windows)]
use super::constants::{
    OS_NAME_WINDOWS_10, OS_NAME_WINDOWS_11, OS_NAME_WINDOWS_SERVER, WINDOWS_11_FIRST_BUILD,
};

/// 操作系统名称与版本号。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OsInfo {
    /// 如 `Windows 11` / `macOS`。
    pub name: String,
    /// 如 `10.0.22631.4317` / `14.5`。
    pub version: String,
}

/// 日志包 `environment.json` 的内容。
#[derive(Debug, Clone, Serialize)]
pub struct EnvironmentInfo {
    pub app_version: String,
    pub product_name: String,
    pub channel: Option<String>,
    pub build_unix: i64,
    pub os_name: String,
    pub os_version: String,
    pub arch: String,
    pub family: String,
    pub generated_at: String,
}

/// 构建渠道（`STABLEDGE_BUILD_CHANNEL`，release 打包注入；dev 构建为空）。
pub fn build_channel() -> Option<String> {
    crate::storage::data_root::BUILD_CHANNEL.map(str::to_string)
}

/// 编译期注入的构建时间（Unix 秒），未注入为 0。
pub fn build_unix() -> i64 {
    option_env!("STABLEDGE_BUILD_UNIX")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0)
}

/// CPU 架构（`x86_64` / `aarch64`）。
pub fn arch() -> String {
    std::env::consts::ARCH.to_string()
}

#[cfg(windows)]
pub fn os_info() -> OsInfo {
    let version = windows_version::OsVersion::current();
    let revision = windows_version::revision();
    OsInfo {
        name: windows_name(windows_version::is_server(), version.build).to_string(),
        version: format!(
            "{}.{}.{}.{}",
            version.major, version.minor, version.build, revision
        ),
    }
}

/// Windows 10 / 11 共用主版本号 10.0，只能按 build 号区分。
#[cfg(windows)]
pub(crate) fn windows_name(is_server: bool, build: u32) -> &'static str {
    if is_server {
        OS_NAME_WINDOWS_SERVER
    } else if build >= WINDOWS_11_FIRST_BUILD {
        OS_NAME_WINDOWS_11
    } else {
        OS_NAME_WINDOWS_10
    }
}

#[cfg(target_os = "macos")]
pub fn os_info() -> OsInfo {
    let version = std::fs::read_to_string(MACOS_VERSION_PLIST)
        .ok()
        .and_then(|plist| plist_string_value(&plist, MACOS_PRODUCT_VERSION_KEY))
        .unwrap_or_default();
    OsInfo {
        name: OS_NAME_MACOS.to_string(),
        version,
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn os_info() -> OsInfo {
    OsInfo {
        name: std::env::consts::OS.to_string(),
        version: String::new(),
    }
}

/// 从 XML plist 里取 `<key>{key}</key><string>…</string>` 的值。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn plist_string_value(plist: &str, key: &str) -> Option<String> {
    const STRING_OPEN: &str = "<string>";
    const STRING_CLOSE: &str = "</string>";
    let key_tag = format!("<key>{key}</key>");
    let after_key = &plist[plist.find(&key_tag)? + key_tag.len()..];
    let value_start = after_key.find(STRING_OPEN)? + STRING_OPEN.len();
    let rest = &after_key[value_start..];
    let value_end = rest.find(STRING_CLOSE)?;
    Some(rest[..value_end].trim().to_string())
}

/// 组装 `environment.json`。`app_version` / `product_name` 取自 Tauri package info。
pub fn environment(app_version: &str, product_name: &str, generated_at: &str) -> EnvironmentInfo {
    let os = os_info();
    EnvironmentInfo {
        app_version: app_version.to_string(),
        product_name: product_name.to_string(),
        channel: build_channel(),
        build_unix: build_unix(),
        os_name: os.name,
        os_version: os.version,
        arch: arch(),
        family: std::env::consts::FAMILY.to_string(),
        generated_at: generated_at.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plist_value_is_parsed() {
        let plist = "<dict>\n<key>ProductName</key>\n<string>macOS</string>\n\
                     <key>ProductVersion</key>\n\t<string>14.5</string>\n</dict>";
        assert_eq!(
            plist_string_value(plist, "ProductVersion").as_deref(),
            Some("14.5")
        );
        assert_eq!(plist_string_value(plist, "Missing"), None);
    }

    #[cfg(windows)]
    #[test]
    fn windows_name_splits_on_build_22000() {
        assert_eq!(windows_name(false, 19045), OS_NAME_WINDOWS_10);
        assert_eq!(windows_name(false, 22000), OS_NAME_WINDOWS_11);
        assert_eq!(windows_name(false, 26100), OS_NAME_WINDOWS_11);
        assert_eq!(windows_name(true, 26100), OS_NAME_WINDOWS_SERVER);
    }

    #[test]
    fn os_info_has_name_and_environment_fills_fields() {
        let env = environment("0.4.5", "StablEdge", "t");
        assert!(!env.os_name.is_empty());
        assert_eq!(env.arch, std::env::consts::ARCH);
        assert_eq!(env.app_version, "0.4.5");
        #[cfg(windows)]
        assert!(env.os_version.starts_with("10.0."), "{}", env.os_version);
    }
}
