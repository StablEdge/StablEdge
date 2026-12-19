//! `probe` 报 `SBX_USERNS_APPARMOR`（AppArmor 不让启动器建 user namespace）时，只读地多看
//! 四样，好告诉用户该做哪一步。
//!
//! 我们的 deb 给启动器装了一份 AppArmor 配置（规则见
//! `src-tauri/sandbox-launcher/apparmor/README.md`）。它没起作用常见是这几种情况：安装时系统
//! 还不需要它所以没装、被管理员停用、用户改过的那份不再放行、文件在但没加载进内核。四样
//! 东西能把它们分开（包里那份自己也不在时是应用没装全，只能重装安装包）：
//!
//! | 看什么 | 路径 |
//! |---|---|
//! | 配置在不在 | `/etc/apparmor.d/stabledge-sandbox` |
//! | 有没有停用链接 | `/etc/apparmor.d/disable/stabledge-sandbox` |
//! | 和包里那份是否相同 | 对比 `/usr/share/stabledge/apparmor/stabledge-sandbox` |
//! | 升级时有没有另存包里的新版 | `/etc/apparmor.d/stabledge-sandbox.dpkg-dist` |
//!
//! 这里只读、只给建议的种类（类型在 `status.rs`）。要用户执行的命令和文案在界面那一侧；宿主不替用户改系统配置
//! （那要 root），也不因为这里的任何结论改变沙箱开不开。
//!
//! 「在不在」的判法和安装后脚本一致（跟随符号链接，悬空链接算不在）。

use std::path::{Path, PathBuf};

use super::linux_os_release::read_small_text;
use super::status::{AppArmorProfileAdvice, AppArmorProfileFacts, AppArmorProfileReport};

use crate::linux_package_layout as layout;

const PROFILE_PATH: &str = layout::APPARMOR_PROFILE;
const DISABLE_LINK_PATH: &str = layout::APPARMOR_DISABLE_LINK;
const PACKAGED_PATH: &str = layout::APPARMOR_PACKAGED;
const SAVED_PACKAGED_PATH: &str = layout::APPARMOR_SAVED_PACKAGED;
/// 对比配置内容时每份最多读这么多。我们的配置不到 1 KiB；超了就当「比不了」。
const PROFILE_MAX_BYTES: u64 = 64 * 1024;

/// 四样东西的位置。测试里换成临时目录下的路径。
pub(super) struct ProfilePaths {
    pub profile: PathBuf,
    pub disable_link: PathBuf,
    pub packaged: PathBuf,
    pub saved_packaged: PathBuf,
}

impl ProfilePaths {
    pub(super) fn system() -> Self {
        Self {
            profile: PathBuf::from(PROFILE_PATH),
            disable_link: PathBuf::from(DISABLE_LINK_PATH),
            packaged: PathBuf::from(PACKAGED_PATH),
            saved_packaged: PathBuf::from(SAVED_PACKAGED_PATH),
        }
    }
}

/// 先看前面的条件：配置不在时别的都谈不上；被停用时内容对不对都不会加载。
///
/// 配置不在时要分包里那份在不在：安装后脚本是从包里那份复制的，那份也不在就没有东西可装，
/// 重跑脚本什么都不会做。配置在时包里那份在不在只影响「比不比得了」，加载用不到它。
pub(super) fn advise(facts: AppArmorProfileFacts) -> AppArmorProfileAdvice {
    if !facts.installed {
        if facts.packaged_available {
            AppArmorProfileAdvice::Install
        } else {
            AppArmorProfileAdvice::ReinstallPackage
        }
    } else if facts.disabled {
        AppArmorProfileAdvice::Enable
    } else if facts.matches_packaged == Some(false) {
        AppArmorProfileAdvice::RestorePackaged
    } else {
        AppArmorProfileAdvice::Reload
    }
}

fn same_content(left: &Path, right: &Path) -> Option<bool> {
    let left = read_small_text(left, PROFILE_MAX_BYTES)?;
    let right = read_small_text(right, PROFILE_MAX_BYTES)?;
    Some(left == right)
}

pub(super) fn inspect(paths: &ProfilePaths) -> AppArmorProfileReport {
    let facts = AppArmorProfileFacts {
        installed: paths.profile.exists(),
        disabled: paths.disable_link.exists(),
        // 配置不在时读不到，自然是「比不了」。
        matches_packaged: same_content(&paths.profile, &paths.packaged),
        packaged_copy_saved: paths.saved_packaged.exists(),
        packaged_available: paths.packaged.exists(),
    };
    AppArmorProfileReport {
        facts,
        advice: advise(facts),
    }
}

#[cfg(test)]
#[path = "linux_apparmor_check_tests.rs"]
mod tests;
