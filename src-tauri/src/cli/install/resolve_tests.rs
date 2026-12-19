//! 安装计划的环境相关行为：npm 全局 prefix、安装器搜索顺序、模拟升级、pip 解释器选择，
//! 以及用户 `NPM_CONFIG_PREFIX` / .npmrc 不影响落点（真机用例 `#[ignore]`，只在 %TEMP% 下操作）。

use super::super::codes::LOCAL_CLI_INSTALL_FAILED;
use super::constants::NPM_PREFIX_FLAG;
use super::dto::{CliInstallPreviewResponse, InstallSource};
use super::locate::find_in;
use super::preview::preview;
use super::resolve::InstallEnv;
use super::tests::{preview_code, request, Fixture};
use crate::mcp::constants_launch::PATH_LIST_SEPARATOR;
use crate::runtime_bin::{npm_global_bin_dir, npm_global_dir, shell_path_prefix_dirs, DIR_NODE};
use crate::runtime_path::is_within;
#[cfg(windows)]
use std::path::Path;
use std::path::PathBuf;

/// 测试里伪造的、装在 prefix 里的 CLI；名字足够偏，不会被本机 PATH 上的真实程序抢先。
const PROBE_TOOL: &str = "se-prefix-probe-tool";
/// npm 在 prefix 里给它生成的入口文件：Windows 上是 `<名字>.cmd`，其他系统没有扩展名。
const PROBE_TOOL_FILE: &str = if cfg!(windows) {
    "se-prefix-probe-tool.cmd"
} else {
    PROBE_TOOL
};

fn prefix_of(args: &[String]) -> PathBuf {
    let at = args
        .iter()
        .position(|arg| arg == NPM_PREFIX_FLAG)
        .expect("--prefix");
    PathBuf::from(&args[at + 1])
}

fn npm_args(fx: &Fixture, env: &InstallEnv) -> Vec<String> {
    let tsc = request("tsc", InstallSource::Npm, "typescript");
    match preview(fx.root.path(), &fx.tokens, &tsc, env) {
        CliInstallPreviewResponse::Ok { args, .. } => args,
        other => panic!("{other:?}"),
    }
}

/// npm 全局安装的 `--prefix` 指向 `<user_root>/runtime/npm-global`，不在资源目录（内置 node）里。
#[test]
fn npm_global_installs_into_the_app_prefix() {
    let fx = Fixture::new();
    let args = npm_args(&fx, &fx.env());
    assert_eq!(prefix_of(&args), npm_global_dir(fx.root.path()));
    assert_eq!(args.last().map(String::as_str), Some("typescript"));
    assert!(!is_within(&prefix_of(&args), fx.bin.path()));
}

/// 用户目录带空格（如 `C:\Users\John Doe`）：npm 是 `.cmd`，prefix 经标准库批处理转义，计划照常生成。
#[test]
fn prefix_with_spaces_passes_the_batch_check() {
    let fx = Fixture::new();
    let mut env = fx.env();
    env.npm_prefix = fx.root.path().join("John Doe").join("npm-global");
    assert_eq!(prefix_of(&npm_args(&fx, &env)), env.npm_prefix);
}

/// 宿主环境：安装器按「系统 → npm 全局 prefix → 内置运行时」查找；prefix 取自 user_root。
#[test]
fn system_env_searches_host_then_prefix_then_bundled() {
    let (res, user) = (
        tempfile::tempdir().expect("res"),
        tempfile::tempdir().expect("user"),
    );
    let bundled = shell_path_prefix_dirs(res.path());
    for dir in bundled.iter().chain([&npm_global_bin_dir(user.path())]) {
        std::fs::create_dir_all(dir).expect("mkdir");
    }
    let env = InstallEnv::system(res.path(), user.path());
    assert_eq!(env.npm_prefix, npm_global_dir(user.path()));
    let path = env.path_var.expect("path");
    let parts: Vec<PathBuf> = std::env::split_paths(&path).collect();
    let tail = bundled.len() + 1;
    assert!(parts.len() >= tail);
    assert_eq!(parts[parts.len() - tail], npm_global_bin_dir(user.path()));
    assert_eq!(&parts[parts.len() - bundled.len()..], bundled.as_slice());
}

/// 模拟升级：覆盖安装清掉了内置 node 目录，prefix 里装好的 CLI 仍能按名字找到。
#[test]
fn installed_cli_survives_a_replaced_bundled_node() {
    let (res, user) = (
        tempfile::tempdir().expect("res"),
        tempfile::tempdir().expect("user"),
    );
    for dir in shell_path_prefix_dirs(res.path()) {
        std::fs::create_dir_all(dir).expect("mkdir");
    }
    let bin = npm_global_bin_dir(user.path());
    std::fs::create_dir_all(&bin).expect("prefix");
    std::fs::write(bin.join(PROBE_TOOL_FILE), b"").expect("tool");
    std::fs::remove_dir_all(res.path().join(DIR_NODE)).expect("upgrade");
    let env = InstallEnv::system(res.path(), user.path());
    let found = find_in(PROBE_TOOL, &env.path_var.expect("path"), Some(".cmd"));
    assert_eq!(found, Some(bin.join(PROBE_TOOL_FILE)));
}

#[test]
fn pip_skips_store_alias_and_bundled_python() {
    let fx = Fixture::new();
    let alias = tempfile::tempdir().expect("alias");
    let alias_dir = alias.path().join("Microsoft").join("WindowsApps");
    std::fs::create_dir_all(&alias_dir).expect("mkdir");
    std::fs::write(alias_dir.join("python.exe"), b"x").expect("alias");
    let bundled = tempfile::tempdir().expect("bundled");
    std::fs::write(bundled.path().join("python.exe"), b"x").expect("bundled");
    let sep = PATH_LIST_SEPARATOR;
    let mut env = fx.env();
    env.path_var = Some(format!(
        "{}{sep}{}",
        alias_dir.display(),
        bundled.path().display()
    ));
    env.bundled_python_dir = Some(bundled.path().to_path_buf());
    let pip = request("http", InstallSource::Pip, "httpie");
    let response = preview(fx.root.path(), &fx.tokens, &pip, &env);
    assert_eq!(preview_code(&response), LOCAL_CLI_INSTALL_FAILED);

    env.path_var = Some(format!(
        "{}{sep}{}",
        alias_dir.display(),
        fx.bin.path().display()
    ));
    let response = preview(fx.root.path(), &fx.tokens, &pip, &env);
    let CliInstallPreviewResponse::Ok { command, .. } = response else {
        panic!("pip should resolve the real interpreter: {response:?}");
    };
    assert_eq!(PathBuf::from(command), fx.bin.path().join("python.exe"));
}

/// 真机：本机 npm 在用户 .npmrc 写了 prefix、环境里又有 `NPM_CONFIG_PREFIX` 时，命令行 `--prefix`
/// 仍然胜出。只读配置（`npm config get prefix`），不安装任何东西；找不到 npm 时跳过。
#[cfg(windows)]
#[test]
#[ignore = "needs a real npm on PATH"]
fn real_npm_prefers_the_command_line_prefix() {
    const NPM_CONFIG_GET_PREFIX: &[&str] = &["config", "get", "prefix"];
    const ENV_USERCONFIG: &str = "NPM_CONFIG_USERCONFIG";
    const ENV_USER_PREFIX: &str = "NPM_CONFIG_PREFIX";
    let path = std::env::var(crate::mcp::constants_launch::ENV_PATH).ok();
    let Some(npm) = find_in("npm", path.as_deref().unwrap_or_default(), Some(".cmd")) else {
        eprintln!("npm not found, skipped");
        return;
    };
    let temp = tempfile::tempdir().expect("temp");
    let ours = temp.path().join("ours");
    let npmrc = temp.path().join(".npmrc");
    let from_rc = temp.path().join("from-rc");
    std::fs::write(&npmrc, format!("prefix={}\n", from_rc.display())).expect("npmrc");
    let run = |user_prefix: Option<&Path>| {
        let mut cmd = std::process::Command::new(&npm);
        cmd.args(NPM_CONFIG_GET_PREFIX)
            .arg(NPM_PREFIX_FLAG)
            .arg(&ours)
            .env(ENV_USERCONFIG, &npmrc)
            .current_dir(temp.path());
        if let Some(value) = user_prefix {
            cmd.env(ENV_USER_PREFIX, value);
        }
        let out = cmd.output().expect("npm");
        PathBuf::from(String::from_utf8_lossy(&out.stdout).trim())
    };
    let from_env = temp.path().join("from-env");
    assert_eq!(run(None), ours, ".npmrc prefix must lose");
    assert_eq!(run(Some(from_env.as_path())), ours, "env prefix must lose");
}
