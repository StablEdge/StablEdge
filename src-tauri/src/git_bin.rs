//! git 可执行解析：系统 PATH 优先，安装包内置便携 git 兜底，进程级缓存。
//!
//! 设计（见 `docs/工程化强制性要求.md` §六 S5/S6）：
//! - 不在 import 期触发；首次 [`git_bin`] 调用时**一次性**探测并缓存结果，避免
//!   每次 `run_git` 重复 spawn `git --version` 拖慢。
//! - 探测顺序镜像 [`crate::sidecar::binary`]：系统 PATH → exe 同级 / `resources/`
//!   下的便携 git → 兜底短名（最终由调用方在 git 不可用时降级，不 panic）。
//!
//! 便携 git 二进制本身随安装包分发（Windows MinGit：`resources/git/cmd/git.exe`）。
//! 二进制不在源码仓内（体量原因）；缺失时本模块静默回退系统/短名，`resource_check`
//! 负责在生产构建对缺失给出告警。

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::OnceLock;

/// git 短名（依赖 PATH 解析）。系统命中或全部兜底失败时使用。
pub const GIT_BIN_FALLBACK: &str = "git";

/// 便携 git 相对 exe 目录的候选布局（按优先级）。
#[cfg(target_os = "windows")]
const PORTABLE_CANDIDATES: &[&str] = &[
    "git/cmd/git.exe",
    "git/bin/git.exe",
    "resources/git/cmd/git.exe",
    "resources/git/bin/git.exe",
];
#[cfg(not(target_os = "windows"))]
const PORTABLE_CANDIDATES: &[&str] = &["git/bin/git", "resources/git/bin/git"];

static RESOLVED: OnceLock<PathBuf> = OnceLock::new();

/// 系统 PATH 上的 git 是否可用（`git --version` 成功）。
fn system_git_available() -> bool {
    let mut cmd = std::process::Command::new(GIT_BIN_FALLBACK);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    crate::process::no_window::apply_std(&mut cmd);
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

/// 探测一次：系统优先 → exe 同级便携 → 短名兜底。
fn detect() -> PathBuf {
    if system_git_available() {
        tracing::info!(target: "git_bin", "using system git from PATH");
        return PathBuf::from(GIT_BIN_FALLBACK);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for rel in PORTABLE_CANDIDATES {
                let cand = dir.join(rel);
                if cand.is_file() {
                    tracing::info!(target: "git_bin", "using portable git: {}", cand.display());
                    return cand;
                }
            }
        }
    }
    tracing::warn!(target: "git_bin", "no system/portable git found; falling back to short name");
    PathBuf::from(GIT_BIN_FALLBACK)
}

/// 返回解析后的 git 可执行路径（进程级缓存）。
pub fn git_bin() -> PathBuf {
    RESOLVED.get_or_init(detect).clone()
}

/// 是否在用安装包内置的便携 git（通常不带 Git Credential Manager，HTTPS 认证可能失败）。
pub fn is_portable() -> bool {
    git_bin() != std::path::Path::new(GIT_BIN_FALLBACK)
}
