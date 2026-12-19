//! Linux 应用内更新的纯逻辑：拼文件名、认文件头、读清单里的修订号、判断清单给的是不是更新。
//! 包类型和本机修订号两种宿主都要，在 [`crate::package_identity`]。
//!
//! 这里不碰系统、不联网，所有平台都编进单测；真正调用的地方只在 Linux 上（`*_linux.rs`）。
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::cmp::Ordering;

use semver::{Prerelease, Version};
use serde_json::Value;

use super::cache::installer_file_name;
use super::constants::INSTALLER_FILE_PREFIX;
use super::linux_constants::{
    DEB_EXTENSION, DEB_MAGIC, MANIFEST_REVISION_FIELD, RPM_EXTENSION, RPM_MAGIC,
};
// 包类型、修订号和包身份两种宿主都要，在 `crate::package_identity`；这里只补下载、落盘用到的。
use crate::package_identity::{in_revision_range, parse_revision, PackageKind};

/// 下载、落盘才用到的部分（只在图形版编）。
impl PackageKind {
    fn extension(self) -> Option<&'static str> {
        match self {
            Self::Deb => Some(DEB_EXTENSION),
            Self::Rpm => Some(RPM_EXTENSION),
            Self::Unknown => None,
        }
    }

    /// 下载下来的字节是不是这种包（只看文件头）。
    pub(crate) fn matches(self, bytes: &[u8]) -> bool {
        match self {
            Self::Deb => bytes.starts_with(DEB_MAGIC),
            Self::Rpm => bytes.starts_with(RPM_MAGIC),
            Self::Unknown => false,
        }
    }
}

/// 落盘的文件名 `update-<版本号>.deb` / `.rpm`。版本号的字符规则和 Windows 的安装包文件名同一份；
/// 不能拿来拼文件名、或包类型认不出时返回 `None`。
pub(crate) fn package_file_name(version: &str, kind: PackageKind) -> Option<String> {
    let extension = kind.extension()?;
    installer_file_name(version)?;
    Some(format!("{INSTALLER_FILE_PREFIX}{version}{extension}"))
}

/// 清单里的修订号。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ManifestRevision {
    /// 清单没带这个字段（或者是 `null`）。
    Missing,
    /// 带了但不是合法的修订号。
    Invalid,
    Valid(u32),
}

impl ManifestRevision {
    pub(crate) fn value(self) -> Option<u32> {
        match self {
            Self::Valid(revision) => Some(revision),
            Self::Missing | Self::Invalid => None,
        }
    }
}

/// 从清单原文里读修订号。数字和十进制字符串两种写法都认（DAB 文档只是草案，没写死类型）。
pub(crate) fn manifest_revision(raw_json: &Value) -> ManifestRevision {
    let parsed = match raw_json.get(MANIFEST_REVISION_FIELD) {
        None | Some(Value::Null) => return ManifestRevision::Missing,
        Some(Value::Number(number)) => number
            .as_u64()
            .and_then(|value| u32::try_from(value).ok())
            .filter(in_revision_range),
        Some(Value::String(text)) => parse_revision(text),
        Some(_) => None,
    };
    parsed.map_or(ManifestRevision::Invalid, ManifestRevision::Valid)
}

/// 版本号可能是包的写法 `0.4.6-1`（版本号-修订号）：semver 把 `-1` 当预发布号，会排在 `0.4.6`
/// 前面。预发布号是一个合法修订号（且没有构建元数据）时拆出来当修订号，剩下的当版本号；
/// 别的预发布写法（`0.4.6-beta.1`）原样留着。
pub(crate) fn split_package_version(version: &Version) -> (Version, Option<u32>) {
    match parse_revision(version.pre.as_str()) {
        Some(revision) if version.build.is_empty() => {
            let mut base = version.clone();
            base.pre = Prerelease::EMPTY;
            (base, Some(revision))
        }
        _ => (version.clone(), None),
    }
}

/// 清单版本和本机版本比（两边都先按 [`split_package_version`] 去掉修订号后缀），
/// 连同清单版本号里拆出的修订号一起返回。任何一边读不出来都按「不比本机新」处理。
pub(crate) fn compare_package_versions(remote: &str, current: &str) -> (Ordering, Option<u32>) {
    let parse = |text: &str| Version::parse(text.trim_start_matches('v'));
    match (parse(remote), parse(current)) {
        (Ok(remote), Ok(current)) => {
            let (remote, suffix) = split_package_version(&remote);
            let (current, _) = split_package_version(&current);
            (remote.cmp(&current), suffix)
        }
        _ => (Ordering::Less, None),
    }
}

/// 清单的修订号：清单的 `revision` 字段为准；字段没带时用版本号里的 `-修订号` 后缀。
pub(crate) fn effective_revision(field: ManifestRevision, suffix: Option<u32>) -> ManifestRevision {
    match (field, suffix) {
        (ManifestRevision::Missing, Some(revision)) => ManifestRevision::Valid(revision),
        _ => field,
    }
}

/// 清单给的这一版算不算更新。`ordering` 是清单版本和本机版本比的结果。
///
/// - 版本更高：算，不看修订号（装的时候小程序自己再比一次包里写的版本）。
/// - 版本相同：只有清单带了合法的修订号、本机修订号已知、且清单的更大时才算。
/// - 版本更低：不算。
pub(crate) fn is_newer(ordering: Ordering, remote: ManifestRevision, local: Option<u32>) -> bool {
    match ordering {
        Ordering::Greater => true,
        Ordering::Equal => match (remote, local) {
            (ManifestRevision::Valid(remote), Some(local)) => remote > local,
            _ => false,
        },
        Ordering::Less => false,
    }
}

#[cfg(test)]
#[path = "linux_package_tests.rs"]
mod tests;
