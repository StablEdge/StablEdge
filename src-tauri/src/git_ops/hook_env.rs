//! 提交 / 合并钩子的 PATH（§4.3）。
//!
//! 钩子依赖 `node`、`python` 等命令。macOS 上从 Dock / Finder 启动的应用拿不到用户 shell
//! 里的 PATH（nvm、Homebrew），钩子会报 `command not found`。因此 macOS 先解析用户登录
//! shell 的 PATH（一次，进程级缓存），再拼上当前进程的 PATH；内置 Node / Python 只**追加在
//! 末尾**兜底，不能像 Agent 终端那样放在前面，否则会顶替用户项目指定的 Node 版本。

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use super::commit_constants as cc;

static LOGIN_SHELL_PATH: OnceLock<Option<String>> = OnceLock::new();

/// 读取登录 shell 的 PATH（仅 macOS；失败或超时返回 `None`）。
async fn login_shell_path() -> Option<String> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    if let Some(cached) = LOGIN_SHELL_PATH.get() {
        return cached.clone();
    }
    let shell = std::env::var(cc::ENV_SHELL).unwrap_or_else(|_| cc::DEFAULT_LOGIN_SHELL.into());
    let mut cmd = crate::process::no_window::tokio_command(shell);
    cmd.args(cc::LOGIN_SHELL_ARGS)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    let resolved = match tokio::time::timeout(cc::LOGIN_SHELL_TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
            (!text.is_empty()).then_some(text)
        }
        _ => None,
    };
    let _ = LOGIN_SHELL_PATH.set(resolved.clone());
    resolved
}

/// 按顺序拼接 PATH 并去重：登录 shell → 当前进程 → 内置运行时（只作兜底）。
pub(super) fn compose_path(
    login: Option<&str>,
    current: Option<&std::ffi::OsStr>,
    fallback_dirs: &[PathBuf],
) -> Option<OsString> {
    let mut entries: Vec<PathBuf> = Vec::new();
    let mut push = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && !entries.contains(&dir) {
            entries.push(dir);
        }
    };
    if let Some(login) = login {
        std::env::split_paths(login).for_each(&mut push);
    }
    if let Some(current) = current {
        std::env::split_paths(current).for_each(&mut push);
    }
    fallback_dirs.iter().cloned().for_each(&mut push);
    std::env::join_paths(entries).ok()
}

/// 给钩子子进程用的 PATH；`resource_dir` 为安装包资源目录（内置运行时），没有时只用前两段。
pub(super) async fn hook_path(resource_dir: Option<&Path>) -> Option<String> {
    let login = login_shell_path().await;
    let current = std::env::var_os(cc::ENV_PATH);
    let fallback: Vec<PathBuf> = resource_dir
        .map(crate::runtime_bin::shell_path_prefix_dirs)
        .unwrap_or_default()
        .into_iter()
        .map(crate::runtime_bin::strip_verbatim_prefix)
        .filter(|dir| dir.exists())
        .collect();
    compose_path(login.as_deref(), current.as_deref(), &fallback)
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_path_comes_first_and_bundled_runtime_last() {
        let sep = if cfg!(windows) { ";" } else { ":" };
        let login = format!("/opt/homebrew/bin{sep}/usr/bin");
        let current = OsString::from(format!("/usr/bin{sep}/bin"));
        let bundled = vec![PathBuf::from("/app/node/bin")];
        let joined = compose_path(Some(&login), Some(&current), &bundled).unwrap();
        let parts: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(
            parts,
            vec![
                PathBuf::from("/opt/homebrew/bin"),
                PathBuf::from("/usr/bin"),
                PathBuf::from("/bin"),
                PathBuf::from("/app/node/bin"),
            ]
        );
    }

    #[test]
    fn missing_login_shell_keeps_current_path() {
        let current = OsString::from("/usr/bin");
        let joined = compose_path(None, Some(&current), &[]).unwrap();
        assert_eq!(joined, OsString::from("/usr/bin"));
    }
}
