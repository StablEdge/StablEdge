//! 本机这份程序是哪种 Linux 包装的（包身份）：更新通道 `target`、上报的修订号、能不能应用内安装。
//!
//! 图形版和纯终端宿主都编：图形版的 `updates_package_identity` 命令（经 `update_staging::host`
//! 转出）和终端版桥的更新策略请求（`tui_bridge::update_policy`）用同一份。包类型的来源分两种：
//!
//! - 图形版：打包工具写进程序里的包类型（`tauri::utils::platform::bundle_type`）；
//! - 纯终端宿主（不链 tauri）：纯终端包装进去的包型标记文件 `PACKAGE_KIND_FILE`
//!   （出包脚本 `scripts/linux/package-constants.mjs` 的 `PACKAGE_KIND_FILE`，内容是 `deb` / `rpm`）。
//!
//! 认不出时是 [`PackageKind::Unknown`]：不报修订号、不支持应用内安装。不是 Linux 时没有包身份。
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use serde::Serialize;
use specta::Type;

/// 更新通道（策略接口的 `target`、清单的平台键），和 DAB 约定的包类型写法一致。
pub(crate) const TARGET_DEB: &str = "linux-deb";
pub(crate) const TARGET_RPM: &str = "linux-rpm";
/// 认不出自己是 deb 还是 rpm 装的（开发构建、AppImage、自己解压的）。DAB 对它一律答没有更新。
pub(crate) const TARGET_UNKNOWN: &str = "linux-unknown";

/// 修订号的范围，和更新安装小程序、出包脚本一致。
pub(crate) const REVISION_MIN: u32 = 1;
pub(crate) const REVISION_MAX: u32 = 2_147_483_647;
/// 本构建的修订号原文，由 `build.rs` 从 `src-tauri/linux/package-revision` 读进来（两种形态都注入）。
pub(crate) const LOCAL_PACKAGE_REVISION_RAW: &str = env!("STABLEDGE_LINUX_PACKAGE_REVISION");

/// 纯终端包的包型标记文件，和出包脚本的 `PACKAGE_KIND_FILE` 是同一个路径（按包名推出：官方版
/// `/usr/lib/stabledge/package-kind`，Me `/usr/lib/stabledge-me/package-kind`）；图形包不带它。
#[cfg(not(feature = "gui"))]
pub(crate) const PACKAGE_KIND_FILE: &str = crate::linux_package_layout::PACKAGE_KIND_FILE;
/// 标记文件的内容（去掉首尾空白后），和出包脚本写进去的包型一致。
#[cfg(any(not(feature = "gui"), test))]
pub(crate) const MARKER_DEB: &str = "deb";
#[cfg(any(not(feature = "gui"), test))]
pub(crate) const MARKER_RPM: &str = "rpm";

/// 本机这份程序是哪种包装的（Linux 的 `updates_package_identity`）。别的平台只用到它的类型。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PackageIdentity {
    /// 更新通道：`linux-deb` / `linux-rpm`，认不出时 `linux-unknown`。
    pub target: String,
    /// 上报给更新服务器的修订号；认不出包类型时为 `None`。
    pub revision: Option<u32>,
    /// 这个构建能不能在应用内安装（认得出包类型）。小程序在不在要到下载、安装时才查。
    pub installable: bool,
}

/// 本机这份程序是哪种包装上的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PackageKind {
    Deb,
    Rpm,
    /// 认不出来：开发构建、AppImage、自己解压的。不支持应用内安装，也不上报修订号。
    Unknown,
}

impl PackageKind {
    /// 打包工具写进程序里的包类型（`tauri::utils::platform::bundle_type`）换成这里的分类。
    #[cfg(feature = "gui")]
    pub(crate) fn from_bundle(bundle: Option<tauri::utils::config::BundleType>) -> Self {
        use tauri::utils::config::BundleType;
        match bundle {
            Some(BundleType::Deb) => Self::Deb,
            Some(BundleType::Rpm) => Self::Rpm,
            _ => Self::Unknown,
        }
    }

    /// 包型标记文件的内容换成这里的分类；内容不对时认不出。
    #[cfg(any(not(feature = "gui"), test))]
    pub(crate) fn from_marker(text: &str) -> Self {
        match text.trim() {
            MARKER_DEB => Self::Deb,
            MARKER_RPM => Self::Rpm,
            _ => Self::Unknown,
        }
    }

    /// 更新通道：策略接口的 `target`，和清单地址第一段 `linux-{{bundle_type}}` 换出来的值一致。
    pub(crate) fn target(self) -> &'static str {
        match self {
            Self::Deb => TARGET_DEB,
            Self::Rpm => TARGET_RPM,
            Self::Unknown => TARGET_UNKNOWN,
        }
    }

    pub(crate) fn supports_install(self) -> bool {
        self != Self::Unknown
    }

    /// 上报给更新服务器的修订号：认不出包类型时不报（DAB 对不带修订号的一律答没有更新）。
    pub(crate) fn reported_revision(self, local: Option<u32>) -> Option<u32> {
        if self.supports_install() {
            local
        } else {
            None
        }
    }
}

/// 本机这份程序的包类型（图形版）。
#[cfg(feature = "gui")]
pub(crate) fn detect_kind() -> PackageKind {
    PackageKind::from_bundle(tauri::utils::platform::bundle_type())
}

/// 本机这份程序的包类型（纯终端宿主）：读包型标记文件，读不到或内容不对时认不出。
/// 标记文件装好后不会变，只读一次。
#[cfg(not(feature = "gui"))]
pub(crate) fn detect_kind() -> PackageKind {
    static KIND: std::sync::OnceLock<PackageKind> = std::sync::OnceLock::new();
    *KIND.get_or_init(|| {
        std::fs::read_to_string(PACKAGE_KIND_FILE)
            .map(|text| PackageKind::from_marker(&text))
            .unwrap_or(PackageKind::Unknown)
    })
}

/// 修订号原文：十进制正整数，不带前导零、空白和符号，在 1～2147483647 之间。
pub(crate) fn parse_revision(raw: &str) -> Option<u32> {
    let well_formed =
        !raw.is_empty() && !raw.starts_with('0') && raw.bytes().all(|byte| byte.is_ascii_digit());
    if !well_formed {
        return None;
    }
    raw.parse::<u32>().ok().filter(in_revision_range)
}

pub(crate) fn in_revision_range(revision: &u32) -> bool {
    (REVISION_MIN..=REVISION_MAX).contains(revision)
}

/// 本构建编进去的修订号；文件内容不对（只会出现在非 Linux 构建上）时为 `None`。
pub(crate) fn local_revision() -> Option<u32> {
    parse_revision(LOCAL_PACKAGE_REVISION_RAW)
}

/// 本机的包类型和修订号；不是 Linux 时为 `None`。
#[cfg(target_os = "linux")]
pub(crate) fn package_identity() -> Option<PackageIdentity> {
    let kind = detect_kind();
    Some(PackageIdentity {
        target: kind.target().to_owned(),
        revision: kind.reported_revision(local_revision()),
        installable: kind.supports_install(),
    })
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn package_identity() -> Option<PackageIdentity> {
    None
}

#[cfg(test)]
#[path = "package_identity_tests.rs"]
mod tests;
