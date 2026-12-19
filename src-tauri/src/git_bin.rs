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
// macOS `.app` 布局：可执行在 `Contents/MacOS/`，bundle 资源在
// `Contents/Resources/`（`resources/git/` → `Contents/Resources/git/`）。故便携
// git 相对 exe 目录是 `../Resources/git/bin/git`。`..` 由 OS 在 `is_file()` 的
// stat 时解析；命中后 git 以自身 realpath 反推 `libexec/git-core` exec-path，
// 无需额外设 GIT_EXEC_PATH。另保留 `resources/git/...` 兜底（资源与 exe 同级
// 的非 bundle 布局，如某些 dev / Linux 场景）。
#[cfg(target_os = "macos")]
const PORTABLE_CANDIDATES: &[&str] = &[
    "../Resources/git/bin/git",
    "git/bin/git",
    "resources/git/bin/git",
];
#[cfg(all(unix, not(target_os = "macos")))]
const PORTABLE_CANDIDATES: &[&str] = &["git/bin/git", "resources/git/bin/git"];

static RESOLVED: OnceLock<PathBuf> = OnceLock::new();

/// 系统 PATH 上的 git 是否可用（`git --version` 成功）。
fn system_git_available() -> bool {
    // macOS：`/usr/bin/git` 在没装命令行工具时是占位程序，一调用就弹「安装命令行开发者工具」，
    // 先排除它，再去跑 `git --version`。
    #[cfg(target_os = "macos")]
    {
        if !macos_shim::system_git_safe_to_probe() {
            tracing::info!(target: "git_bin", "skip /usr/bin/git: Command Line Tools not installed");
            return false;
        }
    }
    let mut cmd = std::process::Command::new(GIT_BIN_FALLBACK);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    crate::process::no_window::apply_std(&mut cmd);
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

/// macOS 的 `/usr/bin/git` 占位程序判定（Windows / Linux 不编译）。
#[cfg(target_os = "macos")]
mod macos_shim {
    use std::ffi::OsStr;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};

    /// 系统自带、未装命令行工具时会弹安装框的占位程序所在目录。
    const APPLE_SHIM_DIR: &str = "/usr/bin";

    /// PATH 上第一个 `git` 是否可以放心去跑 `git --version`（不会弹安装框）。
    pub(super) fn system_git_safe_to_probe() -> bool {
        let path = std::env::var_os("PATH");
        let first = path
            .as_deref()
            .and_then(|p| first_in_path(p, super::GIT_BIN_FALLBACK));
        safe_to_probe(first.as_deref(), command_line_tools_installed)
    }

    /// PATH 上找不到 git 时返回 true（让 `git --version` 自己失败）；命中 `/usr/bin/git`
    /// 时只有命令行工具已安装才返回 true；其它位置（Homebrew、Xcode 等）都是真 git。
    pub(super) fn safe_to_probe(
        first_git: Option<&Path>,
        clt_installed: impl FnOnce() -> bool,
    ) -> bool {
        match first_git {
            Some(p) if is_apple_shim(p) => clt_installed(),
            _ => true,
        }
    }

    pub(super) fn is_apple_shim(path: &Path) -> bool {
        path.parent() == Some(Path::new(APPLE_SHIM_DIR))
    }

    /// 按 PATH 顺序找第一个存在的 `name` 文件（与 `Command::new` 的解析顺序一致）。
    pub(super) fn first_in_path(path_var: &OsStr, name: &str) -> Option<PathBuf> {
        std::env::split_paths(path_var)
            .filter(|dir| !dir.as_os_str().is_empty())
            .map(|dir| dir.join(name))
            .find(|cand| cand.is_file())
    }

    /// `xcode-select -p` 本身不会弹框：成功且打印的目录真实存在，才说明占位程序有真 git 可转发。
    fn command_line_tools_installed() -> bool {
        let out = Command::new("/usr/bin/xcode-select")
            .arg("-p")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output();
        match out {
            Ok(o) => developer_dir_usable(o.status.success(), &o.stdout, |p| p.is_dir()),
            Err(_) => false,
        }
    }

    /// `xcode-select -p` 的结论：退出码成功、输出一个非空路径、且该目录存在
    /// （命令行工具被手动删掉时路径仍会被打印出来）。
    pub(super) fn developer_dir_usable(
        success: bool,
        stdout: &[u8],
        dir_exists: impl FnOnce(&Path) -> bool,
    ) -> bool {
        if !success {
            return false;
        }
        let text = String::from_utf8_lossy(stdout);
        let dir = text.trim();
        !dir.is_empty() && dir_exists(Path::new(dir))
    }
}

#[cfg(all(test, target_os = "macos"))]
mod macos_shim_tests {
    use super::macos_shim::*;
    use std::ffi::OsString;
    use std::path::Path;

    #[test]
    fn usr_bin_git_requires_command_line_tools() {
        let shim = Path::new("/usr/bin/git");
        assert!(is_apple_shim(shim));
        assert!(!safe_to_probe(Some(shim), || false));
        assert!(safe_to_probe(Some(shim), || true));
    }

    #[test]
    fn other_git_locations_are_probed_without_asking_xcode_select() {
        let never = || -> bool { panic!("不应调用 xcode-select") };
        for p in [
            "/opt/homebrew/bin/git",
            "/usr/local/bin/git",
            "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
        ] {
            assert!(!is_apple_shim(Path::new(p)), "{p}");
            assert!(safe_to_probe(Some(Path::new(p)), never));
        }
        assert!(safe_to_probe(None, never));
    }

    #[test]
    fn developer_dir_needs_success_non_empty_and_existing() {
        let clt: &[u8] = b"/Library/Developer/CommandLineTools\n";
        let exists = |_: &Path| true;
        assert!(developer_dir_usable(true, clt, exists));
        assert!(!developer_dir_usable(false, clt, exists));
        assert!(!developer_dir_usable(true, b"  \n", exists));
        assert!(!developer_dir_usable(true, clt, |_| false));
    }

    #[test]
    fn first_in_path_follows_path_order_and_skips_missing() {
        let tmp = std::env::temp_dir().join(format!("git_bin_shim_{}", std::process::id()));
        let (a, b) = (tmp.join("a"), tmp.join("b"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(b.join("git"), b"").unwrap();
        let path: OsString =
            std::env::join_paths([tmp.join("missing"), a.clone(), b.clone()]).unwrap();
        assert_eq!(first_in_path(&path, "git"), Some(b.join("git")));
        std::fs::write(a.join("git"), b"").unwrap();
        assert_eq!(first_in_path(&path, "git"), Some(a.join("git")));
        assert_eq!(first_in_path(&path, "no-such-tool"), None);
        let _ = std::fs::remove_dir_all(&tmp);
    }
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
