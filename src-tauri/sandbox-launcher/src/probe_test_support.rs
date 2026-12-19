//! probe 两个测试模块共用的样例和辅助函数（只在 cfg(test) 下编译）。

use super::*;

use crate::bwrap_features::features_for;

pub(super) const BWRAP: &str = "/usr/bin/bwrap";
pub(super) const BWRAP_VERSION: &str = "0.9.0";
pub(super) const ALLOWED_LABEL: &str = "stabledge-sandbox (unconfined)";
/// 报告里的键，顺序就是输出顺序。改这里等于改契约。
pub(super) const KEYS: [&str; 16] = [
    "probe_version",
    "launcher_version",
    "proto",
    "usable",
    "reason",
    "landlock_abi",
    "bwrap_state",
    "bwrap_path",
    "bwrap_version",
    "bwrap_setuid",
    "apparmor_restrict_userns",
    "apparmor_label",
    "max_user_namespaces",
    "unprivileged_userns_clone",
    "selftest",
    "detail",
];

/// 一台一切正常的 Ubuntu 24.04：AppArmor 限制开着，启动器被单独放行，自检通过。
pub(super) fn usable() -> Facts {
    Facts {
        landlock_abi: 4,
        bwrap_state: BwrapState::Ok,
        bwrap_path: Some(BWRAP.to_string()),
        bwrap_version: Some(BWRAP_VERSION.to_string()),
        bwrap_setuid: false,
        bwrap_features: features_for(BWRAP_VERSION, false),
        apparmor_restrict_userns: Some(1),
        apparmor_label: Some(ALLOWED_LABEL.to_string()),
        max_user_namespaces: Some(62_000),
        unprivileged_userns_clone: Some(1),
        selftest: SelfTest::Ok,
        detail: String::new(),
    }
}

/// 自检失败、但没有任何一项事实能解释原因的机器（没有 AppArmor 限制）。
pub(super) fn selftest_failed() -> Facts {
    Facts {
        apparmor_restrict_userns: None,
        apparmor_label: None,
        unprivileged_userns_clone: None,
        selftest: SelfTest::Failed,
        detail: "自检失败（退出码 1）：bwrap: 某个原因".to_string(),
        ..usable()
    }
}

pub(super) fn value_of<'a>(report: &'a str, key: &str) -> &'a str {
    let prefix = format!("{key}=");
    report
        .lines()
        .find_map(|line| line.strip_prefix(prefix.as_str()))
        .unwrap_or_else(|| panic!("报告里没有 {key}：\n{report}"))
}
