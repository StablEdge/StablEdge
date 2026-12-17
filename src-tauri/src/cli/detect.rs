//! 检测：定位可执行文件，运行 `<path> --version` 取第一行。
//!
//! - 定位用 [`resolve_executable_on_disk`]（查找规则同本地 MCP，返回磁盘上的真实文件名），搜索路径是
//!   「系统 PATH → npm 全局 prefix → 内置运行时」（[`search_path`]），探测子进程也用这份 PATH；
//! - 直接启动可执行文件，不经过 shell；`.cmd` / `.bat` 由标准库按批处理规则转义参数（参数只有
//!   常量 `--version`）；Windows 加 `CREATE_NO_WINDOW`（[`crate::process::no_window`]）；
//! - 超时 [`DETECT_TIMEOUT`]，超时或退出码非 0 记为 `error`；找不到记为 `not_found`。只读，不改任何文件。

use super::constants::{DETECT_TIMEOUT, VERSION_ARG, VERSION_MAX_CHARS};
use super::exe_name::resolve_executable_on_disk;
use super::types::CliToolStatus;
use crate::mcp::constants_launch::{ENV_PATH, ENV_PATHEXT};
use crate::runtime_path::host_search_path;
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::time::Duration;

/// 一次检测的结果；`path` 只在找到可执行文件时有值。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Detection {
    pub path: Option<String>,
    pub version: Option<String>,
    pub status: CliToolStatus,
}

impl Detection {
    pub fn not_found() -> Self {
        Self {
            path: None,
            version: None,
            status: CliToolStatus::NotFound,
        }
    }
}

/// 检测用的搜索 PATH：系统 → npm 全局 prefix → 内置运行时（[`host_search_path`]）。
/// cli_install 装到 prefix 里的 CLI 不在系统 PATH 上，只查宿主 PATH 会记成 not_found。
pub fn search_path(user_root: &Path) -> Option<String> {
    host_search_path(user_root)
}

/// 先试登记的路径（仍存在就用它），否则按名字在 `path_var` 里找。
pub fn locate(name: &str, known_path: Option<&str>, path_var: Option<&str>) -> Option<PathBuf> {
    let pathext = std::env::var(ENV_PATHEXT).ok();
    locate_in(name, known_path, path_var, pathext.as_deref())
}

pub fn locate_in(
    name: &str,
    known_path: Option<&str>,
    path_var: Option<&str>,
    pathext: Option<&str>,
) -> Option<PathBuf> {
    known_path
        .filter(|p| Path::new(p).is_absolute())
        .and_then(|p| resolve_executable_on_disk(p, path_var, pathext))
        .or_else(|| resolve_executable_on_disk(name, path_var, pathext))
}

/// 定位并检测一个 CLI。
pub async fn detect(name: &str, known_path: Option<&str>, user_root: &Path) -> Detection {
    let path_var = search_path(user_root);
    match locate(name, known_path, path_var.as_deref()) {
        Some(path) => run_version(&path, path_var.as_deref()).await,
        None => Detection::not_found(),
    }
}

/// 一个待检测的条目：名字、登记的路径（普通条目用）、npx spec（有值时走 npx 检测）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub name: String,
    pub path: Option<String>,
    pub npx_spec: Option<String>,
}

impl Target {
    /// 只有名字、按 PATH 找的条目（扫描候选）。
    pub fn named(name: &str) -> Self {
        Self {
            name: name.to_owned(),
            path: None,
            npx_spec: None,
        }
    }
}

/// 按条目类型选检测方式：npx 条目跑 `npm view`，普通条目跑 `--version`。
pub async fn detect_target(target: &Target, user_root: &Path) -> Detection {
    match target.npx_spec.as_deref() {
        Some(spec) => super::npx::detect(spec, user_root).await,
        None => detect(&target.name, target.path.as_deref(), user_root).await,
    }
}

/// 并发检测一组条目，返回 (名字, 结果)。
pub async fn detect_all(targets: Vec<Target>, user_root: &Path) -> Vec<(String, Detection)> {
    let probes = targets.into_iter().map(|target| async move {
        let detection = detect_target(&target, user_root).await;
        (target.name, detection)
    });
    futures_util::future::join_all(probes).await
}

/// 不经 shell 直接启动 `path args...`，等到 `timeout`；起不来、IO 出错或超时都是 None（不重试）。
/// `path_env` 有值时作为子进程 PATH：npm 生成的 `.cmd` 入口按 PATH 找 node，系统没装 node 时
/// 要靠这份 PATH 里的内置 node 才跑得起来。
pub async fn run_probe(
    path: &Path,
    args: &[&str],
    timeout: Duration,
    path_env: Option<&str>,
) -> Option<Output> {
    let mut cmd = tokio::process::Command::new(path);
    if let Some(path_env) = path_env {
        cmd.env(ENV_PATH, path_env);
    }
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::process::no_window::apply_tokio(&mut cmd);
    let child = cmd
        .spawn()
        .inspect_err(|error| tracing::debug!(%error, "cli probe failed to start"))
        .ok()?;
    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(out)) => Some(out),
        Ok(Err(error)) => {
            tracing::debug!(%error, "cli probe io failed");
            None
        }
        Err(_elapsed) => None,
    }
}

/// 对已定位的可执行文件跑 `--version`。
pub async fn run_version(path: &Path, path_env: Option<&str>) -> Detection {
    match run_probe(path, &[VERSION_ARG], DETECT_TIMEOUT, path_env).await {
        Some(out) if out.status.success() => {
            let version = first_line(&out.stdout).or_else(|| first_line(&out.stderr));
            Detection {
                path: Some(path.display().to_string()),
                version,
                status: CliToolStatus::Installed,
            }
        }
        Some(out) => errored(path, first_line(&out.stdout)),
        None => errored(path, None),
    }
}

fn errored(path: &Path, version: Option<String>) -> Detection {
    Detection {
        path: Some(path.display().to_string()),
        version,
        status: CliToolStatus::Error,
    }
}

/// 输出里第一行非空文本（去掉首尾空白，截到 [`VERSION_MAX_CHARS`]）；没有时为 None。
pub fn first_line(raw: &[u8]) -> Option<String> {
    let text = crate::process::output::decode_console_bytes(raw);
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(VERSION_MAX_CHARS).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 小写扩展名：拼出的路径与测试写入的文件名逐字节相同（PathBuf 比较区分大小写）。
    const TEST_PATHEXT: &str = ".exe";

    #[test]
    fn first_line_skips_blank_lines_and_clips() {
        assert_eq!(
            first_line(b"\r\n  gh version 2.40.0 (2024-01-01)\nhttps://x\n").as_deref(),
            Some("gh version 2.40.0 (2024-01-01)")
        );
        assert_eq!(first_line(b"  \n\n"), None);
        let long = "v".repeat(VERSION_MAX_CHARS * 2);
        assert_eq!(
            first_line(long.as_bytes()).map(|s| s.chars().count()),
            Some(VERSION_MAX_CHARS)
        );
    }

    #[test]
    fn locate_uses_the_given_path_list_only() {
        let dir = tempfile::tempdir().expect("tempdir");
        let file_name = if cfg!(windows) {
            "fakecli.exe"
        } else {
            "fakecli"
        };
        std::fs::write(dir.path().join(file_name), b"x").expect("write");
        let path_var = dir.path().display().to_string();
        let found = locate_in("fakecli", None, Some(&path_var), Some(TEST_PATHEXT));
        assert_eq!(found, Some(dir.path().join(file_name)));
        assert_eq!(
            locate_in("fakecli", None, Some(""), Some(TEST_PATHEXT)),
            None
        );
        assert_eq!(
            locate_in("nope_cli_x", None, Some(&path_var), Some(TEST_PATHEXT)),
            None
        );
    }

    #[test]
    fn a_known_path_wins_and_a_stale_one_falls_back_to_path() {
        let dir = tempfile::tempdir().expect("tempdir");
        let file_name = if cfg!(windows) {
            "pinned.exe"
        } else {
            "pinned"
        };
        let pinned = dir.path().join(file_name);
        std::fs::write(&pinned, b"x").expect("write");
        let pinned_text = pinned.display().to_string();
        assert_eq!(
            locate_in("other", Some(&pinned_text), Some(""), Some(TEST_PATHEXT)),
            Some(pinned.clone())
        );
        let stale = dir.path().join("gone").display().to_string();
        assert_eq!(
            locate_in("other", Some(&stale), Some(""), Some(TEST_PATHEXT)),
            None
        );
    }

    #[tokio::test]
    async fn missing_cli_is_not_found_and_a_broken_binary_is_error() {
        let user = tempfile::tempdir().expect("user");
        assert_eq!(
            detect("stabledge_no_such_cli_x9", None, user.path())
                .await
                .status,
            CliToolStatus::NotFound
        );
        let dir = tempfile::tempdir().expect("tempdir");
        let file_name = if cfg!(windows) {
            "broken.exe"
        } else {
            "broken"
        };
        let broken = dir.path().join(file_name);
        std::fs::write(&broken, b"not an executable").expect("write");
        let detection = run_version(&broken, None).await;
        assert_eq!(detection.status, CliToolStatus::Error);
        assert_eq!(detection.path, Some(broken.display().to_string()));
    }

    /// cli_install 装到 `runtime/npm-global` 的 CLI 不在系统 PATH 上，检测仍能按名字找到它。
    #[tokio::test]
    async fn detect_finds_clis_in_the_app_npm_prefix() {
        let user = tempfile::tempdir().expect("user");
        let prefix = crate::runtime_bin::npm_global_bin_dir(user.path());
        std::fs::create_dir_all(&prefix).expect("prefix");
        let file_name = if cfg!(windows) {
            "stabledge_prefix_cli_x9.exe"
        } else {
            "stabledge_prefix_cli_x9"
        };
        std::fs::write(prefix.join(file_name), b"not an executable").expect("write");
        let detection = detect("stabledge_prefix_cli_x9", None, user.path()).await;
        assert_eq!(
            detection.path,
            Some(prefix.join(file_name).display().to_string())
        );
        let search = search_path(user.path()).expect("search path");
        let cli_bin = crate::runtime_bin::cli_bin_dir(user.path());
        std::fs::create_dir_all(&cli_bin).expect("cli-bin");
        let search_again = search_path(user.path()).expect("search path");
        assert_eq!(search, search_again, "cli-bin is never searched");
    }
}
