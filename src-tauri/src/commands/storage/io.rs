//! 同步阻塞 FS helper + 路径规整工具。
//!
//! - [`walk_dir_size`]：递归统计目录 `(total_bytes, file_count)`，**不
//!   跟随 symlink**（评审轮修复 7）。`storage_directory_size` /
//!   `storage_overview` / `storage_migrate` 均通过
//!   `tokio::task::spawn_blocking` 调用，避免阻塞 async reactor
//!   （评审轮修复 8）。
//! - [`copy_dir_recursive`]：递归 `src → dst` 拷贝，与
//!   [`walk_dir_size`] 同策跳过 symlink，封住"symlink 跟随 → 写出
//!   源目录范围"和"指向祖先 → 无限拷贝"两个 DoS 面。
//! - [`strip_unc_prefix`] / [`norm_for_prefix_check`] /
//!   [`is_nested_migration`]：`storage_migrate` 嵌套拓扑校验所需的
//!   路径规整链路，能跨越 symlink / junction / `..` 别名（评审 Round 2
//!   修复 9 + 补丁）。
//!
//! 所有公开 helper 都标记 `pub(super)`，仅在 `commands::storage` 域内可见。

use std::path::{Path, PathBuf};

mod size_walk;

pub(super) use size_walk::{
    walk_dir_size, walk_dir_size_budgeted, WalkBudget, PROJECT_ROOT_EXCLUSIONS,
};

/// 剥掉 Windows `\\?\` UNC 前缀，让 `starts_with` 的 component 比较不会
/// 因为一侧 canonicalize 带前缀、另一侧不带而误判。与
/// [`crate::security::fs_guard::strip_unc_prefix`] 语义一致。
pub(super) fn strip_unc_prefix(p: PathBuf) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Some(s) = p.to_str() {
            if let Some(stripped) = s.strip_prefix(r"\\?\") {
                return PathBuf::from(stripped);
            }
        }
    }
    p
}

/// 将一个可能**尚未存在**的路径规整到"canonical 形态"。策略：
///
/// 1. 若 `p` 自身存在，直接 `canonicalize`（能解析 symlink / junction / `..`）。
/// 2. 否则**倒着**向上找第一个存在的祖先 `anc`，对 `anc` canonicalize，
///    再把 `anc → p` 之间的 tail 按字面量拼回去。
/// 3. 若连 `p` 的根都不存在（极冷），降级为输入本身。
///
/// 这样即使 `old_path` 是 symlink（`kb-link → real-kb`），用户选的
/// `new_dir = kb-link/sub` 虽然当前还不存在，也能被解析为
/// `real-kb/sub`，和 `old_path.canonicalize() = real-kb` 做 `starts_with`
/// 即可命中嵌套——Round 2 初版"`canonicalize` 失败就 fallback 到 lexical"
/// 正是在这里被绕过。
pub(super) fn norm_for_prefix_check(p: &Path) -> PathBuf {
    if let Ok(c) = p.canonicalize() {
        return strip_unc_prefix(c);
    }

    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = p.to_path_buf();
    loop {
        if let Ok(c) = cursor.canonicalize() {
            let mut resolved = strip_unc_prefix(c);
            for comp in tail.iter().rev() {
                resolved.push(comp);
            }
            return resolved;
        }
        match (
            cursor.file_name().map(|s| s.to_os_string()),
            cursor.parent(),
        ) {
            (Some(name), Some(parent)) => {
                tail.push(name);
                cursor = parent.to_path_buf();
            }
            _ => {
                tracing::warn!(
                    "norm_for_prefix_check: 路径无任何已存在祖先，降级 lexical: {:?}",
                    p
                );
                return p.to_path_buf();
            }
        }
    }
}

/// 判定 `new_dir` 与 `old_path` 是否处于"会触发自复制递归"的嵌套拓扑：
/// 两侧任一包含另一侧（含相等）都要拦截。
///
/// 真正危险的是 `new ⊂ old`（`copy_dir_recursive` 遍历 `old` 时会把
/// `new` 当子目录递归进去形成无限拷贝）；反向 `old ⊂ new` 虽不会递归
/// 放大，但产品语义上等于"把旧目录搬进它自己的孙目录"，后续 `remove_dir_all(old)`
/// 会把刚搬好的新目录一并删掉——同样属于严重不可恢复错误，一并拦截。
///
/// 两侧都走 [`norm_for_prefix_check`]：能解析 symlink / junction / `..`
/// 等别名，封住"通过 symlink 进入源目录内部"的绕过面。
pub(super) fn is_nested_migration(old_path: &Path, new_dir: &Path) -> bool {
    let old_n = norm_for_prefix_check(old_path);
    let new_n = norm_for_prefix_check(new_dir);
    new_n.starts_with(&old_n) || old_n.starts_with(&new_n)
}

/// 递归复制 `src` → `dst`（不跟随 symlink）。
///
/// **安全纪律（评审轮修复 7）**：与 [`walk_dir_size`] 同策——用
/// `entry.file_type()` 判类型，symlink 一律跳过 + `tracing::warn`。跟
/// 随 symlink 拷贝会把 `src` 外的文件搬进知识库目标目录（破坏"迁移只
/// 搬用户数据"的边界），同时规避"symlink 指向祖先 → 无限拷贝 → 磁盘
/// 占满"的 DoS 面。
pub(super) fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<u64, std::io::Error> {
    let mut count: u64 = 0;
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ft = match entry.file_type() {
            Ok(ft) => ft,
            Err(e) => {
                tracing::warn!(
                    "copy_dir_recursive: 读取 file_type 失败，跳过: path={:?} err={}",
                    entry.path(),
                    e
                );
                continue;
            }
        };
        if ft.is_symlink() {
            tracing::warn!(
                "copy_dir_recursive: 跳过 symlink（不跟随）: {:?}",
                entry.path()
            );
            continue;
        }
        let dest_path = dst.join(entry.file_name());
        if ft.is_dir() {
            count += copy_dir_recursive(&entry.path(), &dest_path)?;
        } else if ft.is_file() {
            std::fs::copy(entry.path(), &dest_path)?;
            count += 1;
        }
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    /// 最核心场景：new_dir 尚未存在但祖先存在，规整后应解析到"祖先的
    /// canonical 形态 + tail"。覆盖 Round 2 补丁的核心面，挡 symlink 绕
    /// 过（Unix 下可选 symlink 断言，Windows 创建 symlink 需要特权所以
    /// 不强依赖）。
    #[test]
    fn is_nested_migration_detects_child_under_existing_parent() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let old = tmp.path().join("kb");
        std::fs::create_dir_all(&old).unwrap();

        let nested_child = old.join("sub");
        assert!(is_nested_migration(&old, &nested_child));

        let reverse_parent_of_old: &Path = tmp.path();
        assert!(is_nested_migration(&old, reverse_parent_of_old));

        let equal = old.clone();
        assert!(is_nested_migration(&old, &equal));

        let sibling = tmp.path().join("other");
        assert!(!is_nested_migration(&old, &sibling));
    }

    /// Unix 下构造 `old → real` 的 symlink，用户选 `old/sub`（不存在），
    /// `norm_for_prefix_check` 应把 `old` 解析到 `real`，`old/sub` 解析为
    /// `real/sub`，`is_nested_migration` 必须命中——这正是 Round 2 初版
    /// 被绕过的路径。
    #[cfg(unix)]
    #[test]
    fn is_nested_migration_resolves_symlink_before_compare() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let real = tmp.path().join("real-kb");
        std::fs::create_dir_all(&real).unwrap();
        let link = tmp.path().join("kb-link");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        let nested_via_link = link.join("sub");
        assert!(
            is_nested_migration(&link, &nested_via_link),
            "symlink target 下的嵌套路径必须被判定为嵌套"
        );
    }

    /// Windows 下构造 `kb-junction → real-kb` 的目录 junction，验证嵌套
    /// 判定能穿透 junction 别名（与 Unix symlink 场景对称，闭合
    /// Windows 特有的路径别名面）。
    ///
    /// 之所以选 junction 而不是 symlink：Windows symlink 要求管理员
    /// 权限或 "开发者模式"，CI/本机都未必具备；junction 是目录硬链接，
    /// 非特权 `cmd /C mklink /J` 就能创建。若 `mklink` 不可用（极少数
    /// 精简镜像），测试降级为 skip + `eprintln!`，不阻塞本地构建。
    ///
    /// 真正创建 junction 后，宿主 `norm_for_prefix_check` 会对
    /// `kb-junction` 做 `canonicalize` 解析到 `real-kb`，对
    /// `kb-junction/sub`（不存在）走"倒找祖先"路径解析为
    /// `real-kb/sub`，`starts_with` 命中嵌套。
    #[cfg(windows)]
    pub(super) fn make_junction(link: &Path, target: &Path) -> bool {
        use std::process::Command;

        let mut cmd = Command::new("cmd");
        cmd.args([
            "/C",
            "mklink",
            "/J",
            link.to_str().unwrap(),
            target.to_str().unwrap(),
        ]);
        crate::process::no_window::apply_std(&mut cmd);
        match cmd.status() {
            Ok(s) if s.success() => true,
            Ok(s) => {
                eprintln!(
                    "skip: mklink /J 返回非零退出码 {:?}，本机可能禁用 junction，跳过该测试",
                    s.code()
                );
                false
            }
            Err(e) => {
                eprintln!("skip: 无法执行 cmd mklink: {}，跳过该测试", e);
                false
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn is_nested_migration_resolves_junction_on_windows() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let real = tmp.path().join("real-kb");
        std::fs::create_dir_all(&real).unwrap();
        let junction = tmp.path().join("kb-junction");
        if !make_junction(&junction, &real) {
            return;
        }

        let nested_via_junction = junction.join("sub");
        assert!(
            is_nested_migration(&junction, &nested_via_junction),
            "junction target 下的嵌套路径必须被判定为嵌套"
        );
    }
}
