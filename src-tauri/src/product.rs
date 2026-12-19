//! 产品标识常量：会落盘或占用系统级名字的产品名、目录名、协议名都从这里取。
//!
//! 同一台机器上可能装着不同形态的 StablEdge（正式版、内部版等），这些名字一旦在
//! 业务代码里写死，换形态时就会漏改，两个形态读到对方的数据。新增这类名字时加在这里，
//! 业务代码只引用常量。identifier 与 deep-link 的注册属于 Tauri 配置，这里的
//! [`DEEP_LINK_SCHEME`] 必须与 `tauri.conf.json` 的 `plugins.deep-link` 保持一致。

// me 分支：取值按形态来自 `flavor.rs`（团队版档与 domode 相同），业务代码仍只引用 `product::`。
pub use crate::flavor::{
    ALL_PROJECT_PRIVATE_ENTRIES, DEEP_LINK_SCHEME, DISPLAY_NAME, KEYRING_SERVICE,
    PLUGIN_OAUTH_CALLBACK_URI, PRODUCT_DIR, PROJECT_DATA_DIR, SHARE_DEEPLINK_PREFIX,
    WORKSPACE_MARKER_FILE,
};
// 辅助程序的落盘名运行时由 `sidecar::bin_names` 按平台推出，这两个词干只给单测对照用。
#[cfg(test)]
pub use crate::flavor::{CONNECTOR_BIN_STEM, SIDECAR_BIN_STEM};

// 运行时按 `sidecar::bin_names` 取名（Linux 包里另有前缀）；下面两项留作单测对照 externalBin 落盘名。
#[cfg(all(test, target_os = "windows"))]
const TARGET_TRIPLE: &str = "x86_64-pc-windows-msvc";
#[cfg(all(test, target_os = "macos", target_arch = "aarch64"))]
const TARGET_TRIPLE: &str = "aarch64-apple-darwin";
#[cfg(all(test, target_os = "macos", not(target_arch = "aarch64")))]
const TARGET_TRIPLE: &str = "x86_64-apple-darwin";
#[cfg(all(test, target_os = "linux"))]
const TARGET_TRIPLE: &str = "x86_64-unknown-linux-gnu";

/// `externalBin` 的两种落盘名：`(去掉三元组的名字, 带三元组后缀的名字)`。
#[cfg(test)]
pub fn bundled_binary_names(stem: &str) -> (String, String) {
    let ext = std::env::consts::EXE_SUFFIX;
    (
        format!("{stem}{ext}"),
        format!("{stem}-{TARGET_TRIPLE}{ext}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oauth_callback_uses_own_scheme() {
        assert!(PLUGIN_OAUTH_CALLBACK_URI.starts_with(&format!("{DEEP_LINK_SCHEME}://")));
    }

    #[test]
    fn private_entries_cover_own_flavor() {
        assert!(ALL_PROJECT_PRIVATE_ENTRIES.contains(&WORKSPACE_MARKER_FILE));
        assert!(ALL_PROJECT_PRIVATE_ENTRIES.contains(&PROJECT_DATA_DIR));
    }

    #[test]
    fn bundled_binary_names_follow_stem() {
        let (plain, triple) = bundled_binary_names(SIDECAR_BIN_STEM);
        assert!(plain.starts_with(SIDECAR_BIN_STEM));
        assert!(triple.starts_with(&format!("{SIDECAR_BIN_STEM}-{TARGET_TRIPLE}")));
    }

    #[cfg(not(feature = "me"))]
    #[test]
    fn team_edition_values_unchanged() {
        assert_eq!(DISPLAY_NAME, "StablEdge");
        assert_eq!(PRODUCT_DIR, "StablEdge");
        assert_eq!(KEYRING_SERVICE, "stabedge");
    }
}
