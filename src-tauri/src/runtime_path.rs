//! 子进程搜索 PATH 的两种拼法，以及 Agent 子进程的 npm 全局 prefix。目录布局都取自 [`crate::runtime_bin`]。
//!
//! - Agent 执行环境（终端、shell_execute、任务节点）用 [`agent_shell_env`]：PATH 仍是「内置运行时 →
//!   应用自有 CLI 目录 → 系统」（[`build_agent_shell_path`]）。内置排在前面，`python` / `pip` 才会命中
//!   带 Office 库的内置 CPython，不会被商店别名桩或缺库的系统 Python 截走。
//! - 按用户配置启动或探测的地方（MCP、CLI 检测、cli_install 找安装器）用 [`compose_search_path`]：
//!   「系统 → npm 全局 prefix → 内置运行时」。用户机器上原本找得到的命令解析结果不变，内置只做兜底。
//!
//! `<user_root>/runtime/npm-global` 是 cli_install 和 Agent 子进程共用的 npm 全局 prefix。它不在安装目录里，
//! 应用升级或重装覆盖 `node/` 时，装在里面的 CLI 不受影响。

use crate::runtime_bin::{
    build_agent_shell_path, cli_bin_dir, npm_global_bin_dir, npm_global_dir,
    shell_path_prefix_dirs, strip_verbatim_prefix, DIR_GIT, DIR_NODE, DIR_PYTHON, ENV_PATH,
};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// npm 的全局 prefix 配置。环境变量层的优先级高于各级 .npmrc，低于命令行 `--prefix`。
pub const ENV_NPM_CONFIG_PREFIX: &str = "npm_config_prefix";

/// 内置运行时自带的命令（文件名去扩展名，小写）。这些文件虽然在内置目录里，但属于运行时本身，
/// 不算装在旧位置的 CLI；它们的名字也不能拿来生成 CLI shim。
pub const BUNDLED_RUNTIME_COMMANDS: &[&str] = &[
    "node", "npm", "npx", "corepack", "python", "pythonw", "python3", "pip", "pip3", "git",
];

/// 会被视为旧位置的内置运行时根目录（相对安装包资源目录）。
const BUNDLED_RUNTIME_ROOTS: &[&str] = &[DIR_NODE, DIR_PYTHON, DIR_GIT];

static RESOURCE_DIR: OnceLock<PathBuf> = OnceLock::new();

/// 启动时登记一次资源目录。CLI 检测和旧位置识别从服务层调用，那里拿不到 `AppState`，所以放在进程级。
pub fn register_resource_dir(resource_dir: &Path) {
    let _ = RESOURCE_DIR.set(resource_dir.to_path_buf());
}

/// 已登记的资源目录；测试或启动早期为 None，此时只用系统 PATH 和应用自有目录。
pub fn registered_resource_dir() -> Option<&'static Path> {
    RESOURCE_DIR.get().map(PathBuf::as_path)
}

fn existing_dirs(dirs: impl IntoIterator<Item = PathBuf>) -> impl Iterator<Item = PathBuf> {
    dirs.into_iter()
        .map(strip_verbatim_prefix)
        .filter(|dir| dir.exists())
}

/// 系统 PATH → npm 全局 prefix → 内置运行时，只收实际存在的目录。
///
/// 不含 `runtime/cli-bin`：那里放的是按登记表生成的 shim。检测如果能搜到 shim，登记路径失效时就会把
/// shim 本身记成路径，shim 再指向自己；MCP 的启动解析也不该随用户在能力页启用或停用 CLI 而变化。
pub fn compose_search_path(
    existing: Option<&OsStr>,
    user_root: &Path,
    resource_dir: Option<&Path>,
) -> OsString {
    let host: Vec<PathBuf> = existing
        .map(|path| std::env::split_paths(path).collect())
        .unwrap_or_default();
    let bundled = resource_dir.map(shell_path_prefix_dirs).unwrap_or_default();
    let entries: Vec<PathBuf> = host
        .into_iter()
        .filter(|dir| !dir.as_os_str().is_empty())
        .chain(existing_dirs([npm_global_bin_dir(user_root)]))
        .chain(existing_dirs(bundled))
        .collect();
    std::env::join_paths(entries).unwrap_or_else(|_| existing.unwrap_or_default().to_os_string())
}

/// 宿主 PATH：Windows / Linux 就是当前进程的 PATH。macOS 再把用户登录 shell 的 PATH 合并在后面
/// （去重，进程 PATH 在前）：从访达 / 程序坞启动时进程 PATH 只有系统目录，Homebrew、uv、nvm 等装的命令
/// 都找不到（见 `crate::macos_login_path`，mac 分支保护清单 §55）。从终端启动时进程 PATH 已含这些目录，合并不变。
pub fn host_path_var() -> Option<OsString> {
    let current = std::env::var_os(ENV_PATH);
    #[cfg(target_os = "macos")]
    {
        merge_path_dirs(current.as_deref(), &crate::macos_login_path::search_dirs())
    }
    #[cfg(not(target_os = "macos"))]
    {
        current
    }
}

/// `current` 原样在前，`extra` 里还没出现过的目录按顺序追加在后（已在 `current` 里或重复的跳过）。没有要追加的目录时原样返回
/// `current`（不重新拼接），所以从终端启动、进程 PATH 已完整时结果逐字节不变。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn merge_path_dirs(current: Option<&OsStr>, extra: &[PathBuf]) -> Option<OsString> {
    let mut entries: Vec<PathBuf> = current
        .map(|path| std::env::split_paths(path).collect())
        .unwrap_or_default();
    let mut appended = false;
    for dir in extra {
        if !dir.as_os_str().is_empty() && !entries.contains(dir) {
            entries.push(dir.clone());
            appended = true;
        }
    }
    if !appended {
        return current.map(OsStr::to_os_string);
    }
    std::env::join_paths(entries)
        .ok()
        .or_else(|| current.map(OsStr::to_os_string))
}

/// [`compose_search_path`] 的宿主版：系统 PATH 取当前进程环境（[`host_path_var`]），资源目录取启动时登记的那个。
pub fn host_search_path(user_root: &Path) -> Option<String> {
    let existing = host_path_var();
    compose_search_path(existing.as_deref(), user_root, registered_resource_dir())
        .into_string()
        .ok()
        .filter(|joined| !joined.is_empty())
}

/// Agent 子进程（终端、shell_execute、任务节点）要设置的环境变量：PATH 和 npm 全局 prefix。
///
/// 先建好两个应用自有目录。PATH 只收存在的目录，提前建好后，终端打开期间第一次 `npm i -g`、
/// 或在能力页启用 CLI 生成 shim，新命令都能在同一个终端里直接调用。
/// `npm_config_prefix` 只作用于这些子进程，会盖过用户 .npmrc 里的 prefix，但不写任何 npm 配置文件。
pub fn agent_shell_env(
    resource_dir: &Path,
    user_root: &Path,
    existing: Option<&OsStr>,
) -> Vec<(&'static str, OsString)> {
    for dir in [npm_global_dir(user_root), cli_bin_dir(user_root)] {
        if let Err(error) = std::fs::create_dir_all(&dir) {
            tracing::debug!(%error, "create app CLI dir failed");
        }
    }
    // Unix 的 npm 全局 bin 是 prefix 下的 `bin/`（Windows 就是 prefix 根）：不先建好，PATH 只收存在的目录，
    // 终端里第一次 `npm i -g` 装的命令要重开终端才找得到（mac 分支，保护清单 §51）。
    #[cfg(not(target_os = "windows"))]
    if let Err(error) = std::fs::create_dir_all(npm_global_bin_dir(user_root)) {
        tracing::debug!(%error, "create npm global bin dir failed");
    }
    vec![
        (
            ENV_PATH,
            build_agent_shell_path(resource_dir, user_root, existing),
        ),
        (
            ENV_NPM_CONFIG_PREFIX,
            npm_global_dir(user_root).into_os_string(),
        ),
    ]
}

/// 与 [`agent_shell_env`] 相同，系统 PATH 取当前进程环境（[`host_path_var`]；macOS 含登录 shell 的 PATH，
/// 仍排在内置运行时之后）。
pub fn agent_shell_env_from_host(
    resource_dir: &Path,
    user_root: &Path,
) -> Vec<(&'static str, OsString)> {
    agent_shell_env(resource_dir, user_root, host_path_var().as_deref())
}

/// 取 [`agent_shell_env`] 结果里的 PATH：推送检查探测 git 等程序时，须与执行子进程看到同一份 PATH。
/// 该结果总含 PATH，取不到时返回空串（探测按「无 PATH」处理）。
pub fn agent_env_path<'a>(env: &'a [(&'static str, OsString)]) -> &'a OsStr {
    env.iter()
        .find(|(key, _)| *key == ENV_PATH)
        .map_or(OsStr::new(""), |(_, value)| value.as_os_str())
}

fn component_text(component: std::path::Component<'_>) -> String {
    component.as_os_str().to_string_lossy().into_owned()
}

/// `path` 是否在 `base` 之下（Windows 路径不区分大小写，逐段比较）。
pub fn is_within(path: &Path, base: &Path) -> bool {
    let path = strip_verbatim_prefix(path.to_path_buf());
    let base = strip_verbatim_prefix(base.to_path_buf());
    let mut parts = path.components();
    base.components().all(|expected| {
        parts.next().is_some_and(|actual| {
            component_text(actual).eq_ignore_ascii_case(&component_text(expected))
        })
    })
}

/// 文件名去掉扩展名后的小写形式。
pub fn command_stem(path: &Path) -> String {
    path.file_stem()
        .map(|stem| stem.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

/// 这个路径是不是装在内置运行时目录里的 CLI：在 node / python / git 目录之下，且不是运行时自带的命令。
/// 应用升级或重装会覆盖这些目录，装在里面的 CLI 会丢。
pub fn is_in_bundled_runtime(path: &Path, resource_dir: &Path) -> bool {
    let inside = BUNDLED_RUNTIME_ROOTS
        .iter()
        .any(|root| is_within(path, &resource_dir.join(root)));
    inside && !BUNDLED_RUNTIME_COMMANDS.contains(&command_stem(path).as_str())
}

#[cfg(test)]
#[path = "runtime_path_tests.rs"]
mod tests;
