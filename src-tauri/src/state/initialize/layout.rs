use crate::state::paths;
use std::path::PathBuf;

/// 在 `user_root` 下按 [`paths`] 常量**单点**创建所有一级子目录。
///
/// **单一调用入口**（`docs/工程化落地标准.md §5.1`）：生产路径由
/// `initialize_with_config_dir` 一处调用；测试模块对这个 helper 本身做
/// 行为级回归（见 `ensure_user_root_layout_creates_all_first_level_dirs`），
/// 但**这不等于** `initialize_with_config_dir` 已有独立的可运行行为级测试。
///
/// 抽 helper 的动机（P1-1b Step 11 评审轮 8）：轮 7 只覆盖了
/// 创建用户一级目录并返回后续安全边界复用的会话目录。
///
/// 返回 `conversations_dir`：它是 `initialize` 后续 `FileSecurityGuard`、
/// `migrate_legacy_to_container` 和 `AppState` 字段都要复用的值，避免调用方
/// 再次 `user_root.join(paths::CONVERSATIONS)`（那样会让段名消费散成两处，
/// 重蹈 "single source of truth" 的覆辙）。`CACHE` / `SKILLS`
/// 目录只需要"存在"语义，没有调用方再消费其 `PathBuf`，因此不通过返回值向外
/// 暴露。
pub(crate) fn ensure_user_root_layout(user_root: &std::path::Path) -> std::io::Result<PathBuf> {
    let conversations_dir = user_root.join(paths::CONVERSATIONS);
    for seg in [
        paths::CACHE,
        paths::SKILLS,
        paths::MEMORY,
        paths::RUNTIME,
        paths::PLUGIN,
        paths::PLUGINDATA,
    ] {
        std::fs::create_dir_all(user_root.join(seg))?;
    }
    Ok(conversations_dir)
}

#[cfg(test)]
mod tests {
    //! `initialize` / 一级目录创建的行为级回归。
    //!
    //! 详细评审历程见 `paths.rs` 与 `sidecar_runtime.rs` 各自的测试模块。
    //! 这里只覆盖：
    //! - [`ensure_user_root_layout`] 创建 5 条段名目录的端对端断言。
    //!
    //! 网关端口挑选的用例在 `gateway_ports.rs`。

    use super::*;
    use tempfile::tempdir;

    /// 行为级回归：直接调用 `initialize_with_config_dir` 底层的一级目录创建
    /// helper，断言落盘结果恰好等于 `user_root.join(paths::*)`。
    ///
    #[test]
    fn ensure_user_root_layout_creates_all_first_level_dirs() {
        let dir = tempdir().expect("tempdir");
        let user_root = dir.path().to_path_buf();

        let conversations_dir =
            ensure_user_root_layout(&user_root).expect("ensure_user_root_layout should succeed");

        assert_eq!(
            conversations_dir,
            user_root.join(paths::CONVERSATIONS),
            "returned conversations_dir must be derived from paths::CONVERSATIONS"
        );

        for seg in [
            paths::CACHE,
            paths::SKILLS,
            paths::MEMORY,
            paths::RUNTIME,
            paths::PLUGIN,
            paths::PLUGINDATA,
        ] {
            let p = user_root.join(seg);
            assert!(
                p.is_dir(),
                "expected directory `{}` to be created under user_root",
                seg
            );
        }

        // 再扫一次实际落盘的顶层子目录名集合，防止 helper 在未来被改成
        // "创建 paths::* 的同时还偷偷创建第 6 个字面量目录"这种回归。
        let mut actual: Vec<String> = std::fs::read_dir(&user_root)
            .expect("read user_root")
            .filter_map(|e| e.ok())
            .filter(|e| e.path().is_dir())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        actual.sort();
        let mut expected = vec![
            paths::CACHE.to_string(),
            paths::SKILLS.to_string(),
            paths::MEMORY.to_string(),
            paths::RUNTIME.to_string(),
            paths::PLUGIN.to_string(),
            paths::PLUGINDATA.to_string(),
        ];
        expected.sort();
        assert_eq!(
            actual, expected,
            "user_root's immediate subdirectories must match the precreated paths::* segments"
        );
    }
}
