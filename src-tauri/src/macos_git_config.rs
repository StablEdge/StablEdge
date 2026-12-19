//! macOS：让宿主及其全部子进程里的 git 都能用钥匙串里的凭据。
//!
//! 内置便携 git（Apple Git）读的系统配置是 `/etc/gitconfig`，用户机上通常不存在，于是没有
//! credential helper；而宿主的 git 调用都带 `GIT_TERMINAL_PROMPT=0`，HTTP 仓库的 fetch / push
//! 就直接认证失败（钥匙串里明明有凭据）。Windows 的 Git for Windows 自带 Git Credential
//! Manager，所以 domode 碰不到这个问题。
//!
//! 修法：随 App 分发 `resources/git-macos/gitconfig`（打开 `osxkeychain`，并 include 回常见的
//! 系统配置），在宿主启动最早期把 `GIT_CONFIG_SYSTEM` 指向它。设成进程级环境变量，Agent
//! 终端、宿主 git 调用、Python sidecar 等子进程都会继承，不用逐个改各处的 spawn。
//! 用户的 `~/.gitconfig` 与仓库配置优先级更高，照常生效。
//! 见 `docs/MacOS-only/macos-merge-protection-checklist.md` §16。

use std::ffi::OsString;
use std::path::{Path, PathBuf};

const ENV_GIT_CONFIG_SYSTEM: &str = "GIT_CONFIG_SYSTEM";
const ENV_GIT_CONFIG_NOSYSTEM: &str = "GIT_CONFIG_NOSYSTEM";

/// 配置文件相对宿主可执行文件目录的候选位置（按优先级）。
/// `.app` 里可执行文件在 `Contents/MacOS/`，资源在 `Contents/Resources/`
/// （`tauri.macos.conf.json` 把 `resources/git-macos/` 映射为 `git-macos/`）。
const CANDIDATES: &[&str] = &[
    "../Resources/git-macos/gitconfig",
    "git-macos/gitconfig",
    "resources/git-macos/gitconfig",
];

/// 在宿主启动最早期调用（`run()` 开头、Tauri 与 Tokio 线程起来之前），
/// 这样 `set_var` 不会与其它线程读环境变量并发。
pub fn install() {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let dev_fallback = cfg!(debug_assertions)
        .then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/git-macos/gitconfig"));
    let picked = choose_system_config(
        std::env::var_os(ENV_GIT_CONFIG_SYSTEM),
        std::env::var_os(ENV_GIT_CONFIG_NOSYSTEM),
        candidate_paths(exe_dir.as_deref(), dev_fallback),
        |path| path.is_file(),
    );
    match picked {
        Some(path) => {
            tracing::info!(target: "git_bin", path = %path.display(), "GIT_CONFIG_SYSTEM -> bundled macOS gitconfig");
            std::env::set_var(ENV_GIT_CONFIG_SYSTEM, path);
        }
        None => {
            tracing::debug!(target: "git_bin", "bundled macOS gitconfig not applied");
        }
    }
}

fn candidate_paths(exe_dir: Option<&Path>, dev_fallback: Option<PathBuf>) -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = exe_dir
        .map(|dir| CANDIDATES.iter().map(|rel| dir.join(rel)).collect())
        .unwrap_or_default();
    paths.extend(dev_fallback);
    paths
}

/// 用户自己设过 `GIT_CONFIG_SYSTEM` / `GIT_CONFIG_NOSYSTEM` 时尊重用户，不覆盖。
fn choose_system_config(
    existing_system: Option<OsString>,
    nosystem: Option<OsString>,
    candidates: Vec<PathBuf>,
    exists: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    let user_set = |value: &Option<OsString>| value.as_ref().is_some_and(|v| !v.is_empty());
    if user_set(&existing_system) || user_set(&nosystem) {
        return None;
    }
    candidates.into_iter().find(|path| exists(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundle_paths() -> Vec<PathBuf> {
        candidate_paths(
            Some(Path::new("/Applications/StablEdge.app/Contents/MacOS")),
            None,
        )
    }

    #[test]
    fn picks_the_bundled_config_inside_the_app() {
        let picked = choose_system_config(None, None, bundle_paths(), |p| {
            p.ends_with("Contents/MacOS/../Resources/git-macos/gitconfig")
        });
        assert_eq!(
            picked,
            Some(PathBuf::from(
                "/Applications/StablEdge.app/Contents/MacOS/../Resources/git-macos/gitconfig"
            ))
        );
    }

    #[test]
    fn respects_user_overrides() {
        let any = |_: &Path| true;
        assert!(choose_system_config(Some("/x".into()), None, bundle_paths(), any).is_none());
        assert!(choose_system_config(None, Some("1".into()), bundle_paths(), any).is_none());
        // 空值等同未设置。
        assert!(choose_system_config(Some("".into()), None, bundle_paths(), any).is_some());
    }

    #[test]
    fn skips_when_no_config_file_exists() {
        assert!(choose_system_config(None, None, bundle_paths(), |_| false).is_none());
    }

    #[test]
    fn bundled_config_enables_osxkeychain() {
        let text = std::fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/git-macos/gitconfig"),
        )
        .expect("resources/git-macos/gitconfig");
        assert!(text.contains("helper = osxkeychain"));
        assert!(text.contains("path = /etc/gitconfig"));
    }
}
