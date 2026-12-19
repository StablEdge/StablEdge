//! PATH 两种拼法的顺序、npm 全局 prefix 注入、模拟升级、旧位置识别。只在 %TEMP% 下的假目录里操作。

use super::*;
use crate::cli::exe_name::resolve_executable_on_disk;
use tempfile::tempdir;

const TOOL: &str = "lark-cli";
const TOOL_SHIM_FILE: &str = "lark-cli.cmd";
/// 小写：定位时拼成 `lark-cli` + 扩展名，路径比较区分大小写，须与伪造的 `lark-cli.cmd` 一致。
const TEST_PATHEXT: &str = ".exe;.cmd";

/// 假的安装包资源目录：建好全部内置运行时目录，返回它们（按 [`shell_path_prefix_dirs`] 的顺序）。
fn fake_bundled(resource_dir: &Path) -> Vec<PathBuf> {
    let dirs = shell_path_prefix_dirs(resource_dir);
    for dir in &dirs {
        std::fs::create_dir_all(dir).unwrap();
    }
    dirs
}

fn split(joined: &OsStr) -> Vec<PathBuf> {
    std::env::split_paths(joined).collect()
}

fn host_path(dir: &Path) -> OsString {
    std::env::join_paths([dir]).unwrap()
}

fn install_tool(dir: &Path) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    let file = dir.join(TOOL_SHIM_FILE);
    std::fs::write(&file, b"").unwrap();
    file
}

#[test]
fn search_path_is_host_then_npm_prefix_then_bundled() {
    let (res, user, host) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    let bundled = fake_bundled(res.path());
    let prefix = npm_global_bin_dir(user.path());
    std::fs::create_dir_all(&prefix).unwrap();
    std::fs::create_dir_all(cli_bin_dir(user.path())).unwrap();
    let existing = host_path(host.path());
    let joined = compose_search_path(Some(&existing), user.path(), Some(res.path()));
    let mut expected = vec![host.path().to_path_buf(), prefix];
    expected.extend(bundled);
    assert_eq!(split(&joined), expected, "cli-bin must not be searched");
}

#[test]
fn search_path_skips_missing_dirs_and_empty_host_segments() {
    let (user, host) = (tempdir().unwrap(), tempdir().unwrap());
    let existing = OsString::from(format!(
        "{}{}",
        host.path().display(),
        crate::mcp::constants_launch::PATH_LIST_SEPARATOR
    ));
    let joined = compose_search_path(Some(&existing), user.path(), None);
    assert_eq!(split(&joined), vec![host.path().to_path_buf()]);
}

/// 宿主段合并（mac 分支 §55）：进程 PATH 原样在前，登录 shell 的目录只追加还没有的，顺序保持。
#[test]
fn merge_keeps_current_order_and_appends_only_new_dirs() {
    let current = std::env::join_paths(["/usr/bin", "/bin", "/usr/sbin"]).unwrap();
    let extra = [
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/Users/me/.local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::new(),
    ];
    let merged = merge_path_dirs(Some(&current), &extra).unwrap();
    assert_eq!(
        split(&merged),
        vec![
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
            PathBuf::from("/usr/sbin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/Users/me/.local/bin"),
        ]
    );
}

/// 从终端启动时进程 PATH 已含登录 shell 的目录：合并结果逐字节不变（MCP 指纹、检测结果都不受影响）。
#[test]
fn merge_without_new_dirs_returns_current_verbatim() {
    let sep = crate::mcp::constants_launch::PATH_LIST_SEPARATOR;
    let current = OsString::from(format!("/opt/homebrew/bin{sep}{sep}/usr/bin{sep}"));
    let extra = [
        PathBuf::from("/usr/bin"),
        PathBuf::from("/opt/homebrew/bin/"),
    ];
    assert_eq!(
        merge_path_dirs(Some(&current), &extra),
        Some(current.clone())
    );
    assert_eq!(merge_path_dirs(Some(&current), &[]), Some(current));
    assert_eq!(merge_path_dirs(None, &[]), None);
}

#[test]
fn merge_without_process_path_uses_extra_dirs() {
    let extra = [
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/bin"),
    ];
    let merged = merge_path_dirs(None, &extra).unwrap();
    assert_eq!(split(&merged), extra.to_vec());
}

/// 合并后的宿主段仍在 npm 全局 prefix 与内置运行时之前。
#[test]
fn merged_host_dirs_stay_ahead_of_npm_prefix_and_bundled() {
    let (res, user, host, login) = (
        tempdir().unwrap(),
        tempdir().unwrap(),
        tempdir().unwrap(),
        tempdir().unwrap(),
    );
    let bundled = fake_bundled(res.path());
    let prefix = npm_global_bin_dir(user.path());
    std::fs::create_dir_all(&prefix).unwrap();
    let merged = merge_path_dirs(Some(&host_path(host.path())), &[login.path().to_path_buf()]);
    let joined = compose_search_path(merged.as_deref(), user.path(), Some(res.path()));
    let mut expected = vec![
        host.path().to_path_buf(),
        login.path().to_path_buf(),
        prefix,
    ];
    expected.extend(bundled);
    assert_eq!(split(&joined), expected);
}

/// Windows / Linux：宿主 PATH 就是进程 PATH，不追加任何目录（domode 行为不变）。
#[cfg(not(target_os = "macos"))]
#[test]
fn host_path_is_the_process_path_off_macos() {
    assert_eq!(host_path_var(), std::env::var_os(ENV_PATH));
    let user = tempdir().unwrap();
    assert_eq!(
        host_search_path(user.path()),
        compose_search_path(
            std::env::var_os(ENV_PATH).as_deref(),
            user.path(),
            registered_resource_dir()
        )
        .into_string()
        .ok()
        .filter(|joined| !joined.is_empty())
    );
}

/// macOS：宿主 PATH 以进程 PATH 开头，其后是登录 shell（单测里为回退目录）里还没有的目录。
#[cfg(target_os = "macos")]
#[test]
fn host_path_on_macos_starts_with_the_process_path() {
    let process: Vec<PathBuf> = std::env::var_os(ENV_PATH)
        .map(|path| split(&path))
        .unwrap_or_default();
    let host = host_path_var().map(|path| split(&path)).unwrap_or_default();
    assert_eq!(&host[..process.len()], process.as_slice());
    for dir in crate::macos_login_path::search_dirs() {
        assert!(host.contains(&dir), "{} missing", dir.display());
    }
}

/// 模拟升级：安装目录里的 node 目录被清空后，装在 npm 全局 prefix 里的工具仍能找到。
#[test]
#[cfg_attr(target_os = "macos", ignore = "Windows 语义：按 .cmd + PATHEXT 解析，Unix 要求可执行位（保护清单 §51）")]
fn tools_in_npm_prefix_survive_a_replaced_bundled_runtime() {
    let (res, user, host) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    fake_bundled(res.path());
    let installed = install_tool(&npm_global_bin_dir(user.path()));
    std::fs::remove_dir_all(res.path().join(DIR_NODE)).unwrap();
    let existing = host_path(host.path());
    let joined = compose_search_path(Some(&existing), user.path(), Some(res.path()));
    let found = resolve_executable_on_disk(TOOL, joined.to_str(), Some(TEST_PATHEXT));
    assert_eq!(found, Some(installed.clone()));
    let env = agent_shell_env(res.path(), user.path(), Some(&existing));
    let agent_path = agent_env_path(&env);
    let found = resolve_executable_on_disk(TOOL, agent_path.to_str(), Some(TEST_PATHEXT));
    assert_eq!(found, Some(installed));
}

/// Agent 子进程：PATH 内置在前（npm prefix、cli-bin 随后，系统最后），npm prefix 指向应用自有目录。
#[test]
fn agent_env_keeps_bundled_first_and_points_npm_at_the_app_prefix() {
    let (res, user, host) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    let bundled = fake_bundled(res.path());
    let existing = host_path(host.path());
    let env = agent_shell_env(res.path(), user.path(), Some(&existing));
    assert!(npm_global_dir(user.path()).is_dir() && cli_bin_dir(user.path()).is_dir());
    let path = agent_env_path(&env);
    let mut expected = bundled;
    expected.extend(crate::runtime_bin::agent_cli_dirs(
        user.path(),
        crate::runtime_bin::AGENT_PATH_INCLUDES_NPM_GLOBAL,
    ));
    expected.push(host.path().to_path_buf());
    assert_eq!(split(path), expected);
    let (_, prefix) = env
        .iter()
        .find(|(key, _)| *key == ENV_NPM_CONFIG_PREFIX)
        .unwrap();
    assert_eq!(PathBuf::from(prefix), npm_global_dir(user.path()));
    assert!(!is_within(&npm_global_dir(user.path()), res.path()));
}

/// 用户环境里已有 `NPM_CONFIG_PREFIX`：Windows 环境变量名不区分大小写，注入后只剩我们的值。
#[cfg(windows)]
#[test]
fn agent_env_overrides_the_users_npm_config_prefix() {
    const USER_PREFIX_KEY: &str = "NPM_CONFIG_PREFIX";
    const USER_PREFIX_VALUE: &str = "C:\\Users\\me\\AppData\\Roaming\\npm";
    let (res, user) = (tempdir().unwrap(), tempdir().unwrap());
    let mut cmd = std::process::Command::new("cmd.exe");
    cmd.env(USER_PREFIX_KEY, USER_PREFIX_VALUE);
    cmd.envs(agent_shell_env(res.path(), user.path(), None));
    let prefixes: Vec<_> = cmd
        .get_envs()
        .filter(|(key, _)| key.eq_ignore_ascii_case(ENV_NPM_CONFIG_PREFIX))
        .map(|(_, value)| value.map(PathBuf::from))
        .collect();
    assert_eq!(prefixes, vec![Some(npm_global_dir(user.path()))]);
}

#[test]
fn bundled_runtime_location_is_flagged_only_for_installed_clis() {
    let res = tempdir().unwrap();
    let node = res.path().join(DIR_NODE);
    assert!(is_in_bundled_runtime(
        &node.join(TOOL_SHIM_FILE),
        res.path()
    ));
    let upper = PathBuf::from(res.path().display().to_string().to_uppercase());
    assert!(is_in_bundled_runtime(
        &upper.join("NODE").join(TOOL_SHIM_FILE),
        res.path()
    ));
    let scripts = res
        .path()
        .join(DIR_PYTHON)
        .join("Scripts")
        .join("httpie.exe");
    assert!(is_in_bundled_runtime(&scripts, res.path()));
    for own in ["node.exe", "npm.cmd", "npx.cmd", "corepack.cmd"] {
        assert!(!is_in_bundled_runtime(&node.join(own), res.path()), "{own}");
    }
    let user = tempdir().unwrap();
    let outside = npm_global_bin_dir(user.path()).join(TOOL_SHIM_FILE);
    assert!(!is_in_bundled_runtime(&outside, res.path()));
    let sibling = res.path().join("node-tools").join(TOOL_SHIM_FILE);
    assert!(!is_in_bundled_runtime(&sibling, res.path()));
}
