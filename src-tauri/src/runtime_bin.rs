//! 内置 runtime（Python / Node / Git）路径布局与 agent shell PATH 注入的单一来源。
//!
//! 设计动机（`docs/工程化落地标准.md` §5.3/§5.4 + `工程化强制性要求.md` §七）：
//! agent 的通用执行能力统一走 `shell_execute`，由宿主在**子进程级**把安装包内置的
//! Python / Node / Git 目录前置注入到 `PATH`，让新电脑 / 无对应环境的用户也能直接
//! `python` / `pip` / `node` / `npm` / `npx` / `git`，且**不污染用户系统 PATH**。
//! 检索能力（ripgrep）同样从这里解析绝对路径，避免 Python sidecar 直接依赖系统 PATH。
//!
//! 本模块只负责"路径布局 + PATH 拼接"这一件事：
//! - 子目录名 / 可执行文件名 / 环境变量名集中为具名常量（零魔法值）；
//! - `resource_check` 与 `shell` 路由都从这里取路径，避免双源拼路径。

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// bundle 内置 runtime 顶层子目录名（与 `tauri.conf.json` `bundle.resources` 一致）。
pub const DIR_PYTHON: &str = "python";
pub const DIR_NODE: &str = "node";
pub const DIR_GIT: &str = "git";
pub const DIR_RIPGREP: &str = "ripgrep";
/// 自编的 LGPL 精简版 ffmpeg（只处理音频，音视频转写用）。
pub const DIR_FFMPEG: &str = "ffmpeg";
pub const DIR_SKILL_RUNTIME: &str = "skill-runtime";

/// 进程环境变量名：PATH 在 Windows 上大小写不敏感，统一用大写 `PATH` 写入。
pub const ENV_PATH: &str = "PATH";
const RG_EXE_WINDOWS: &str = "rg.exe";
const RG_EXE_UNIX: &str = "rg";
const FFMPEG_EXE_WINDOWS: &str = "ffmpeg.exe";
const FFMPEG_EXE_UNIX: &str = "ffmpeg";

/// `{user_root}/runtime` 下的二级段名：npm/npx 全局 prefix。
pub const DIR_NPM_GLOBAL: &str = "npm-global";
/// `{user_root}/runtime` 下保留的脚本 / 二进制目录。
pub const DIR_CLI_BIN: &str = "cli-bin";

/// 剥掉 Windows `\\?\` verbatim 前缀（`\\?\UNC\server\share` 还原为
/// `\\server\share`）。Tauri 的 `resource_dir()` 在 dev 下可能返回 verbatim
/// 形态；这种路径拼进子进程 PATH / 命令行后，node 的模块加载器、cmd 的
/// `cd /d` 等都无法解析（node 直接 `EISDIR: lstat 'd:'` 崩溃），因此资源
/// 目录一进 `AppState` 就先规整。非 Windows 平台原样返回。
pub fn strip_verbatim_prefix(p: PathBuf) -> PathBuf {
    if !cfg!(target_os = "windows") {
        return p;
    }
    let Some(s) = p.to_str() else { return p };
    let Some(stripped) = s.strip_prefix(r"\\?\") else {
        return p;
    };
    if let Some(unc) = stripped.strip_prefix(r"UNC\") {
        PathBuf::from(format!(r"\\{unc}"))
    } else {
        PathBuf::from(stripped)
    }
}

/// app 自有 npm 全局 prefix（`{user_root}/runtime/npm-global`）。
/// npm/npx 安装 CLI 时经 `--prefix` / `npm_config_prefix` 指向这里，
/// 与用户机器自身的 npm 全局配置互不可见。
pub fn npm_global_dir(user_root: &Path) -> PathBuf {
    user_root
        .join(crate::state::paths::RUNTIME)
        .join(DIR_NPM_GLOBAL)
}

/// npm 全局 prefix 的 bin 目录：Windows 下就是 prefix 根，Unix 下是 `bin/`
/// 子目录（与 npm 官方布局一致）。
pub fn npm_global_bin_dir(user_root: &Path) -> PathBuf {
    let prefix = npm_global_dir(user_root);
    if cfg!(target_os = "windows") {
        prefix
    } else {
        prefix.join("bin")
    }
}

/// 脚本 / 二进制类 CLI 的安装落点（`{user_root}/runtime/cli-bin`）。
pub fn cli_bin_dir(user_root: &Path) -> PathBuf {
    user_root
        .join(crate::state::paths::RUNTIME)
        .join(DIR_CLI_BIN)
}

/// Agent 子进程（终端、shell_execute、任务节点）的 PATH 是否包含 npm-global，只在这里决定。
/// true：Agent 自己 `npm i -g` 装的命令立即可按名调用，代价是经 npm 装的 CLI 停用后也仍可按名调用；
/// false：npm 装的 CLI 与其他来源一致，只有启用后靠 cli-bin 里的 shim 按名调用。
pub const AGENT_PATH_INCLUDES_NPM_GLOBAL: bool = true;

/// app 自有 CLI 目录（按优先级）：npm-global bin（`include_npm_global` 为真时）、cli-bin。
/// 注入位置在内置 runtime 之后、系统 PATH 之前（见 `build_agent_shell_path`）。
pub fn agent_cli_dirs(user_root: &Path, include_npm_global: bool) -> Vec<PathBuf> {
    let npm = include_npm_global.then(|| npm_global_bin_dir(user_root));
    npm.into_iter().chain([cli_bin_dir(user_root)]).collect()
}

/// 返回内置 CPython 解释器的绝对路径（仅做布局推导，不保证存在）。
pub fn python_exe(resource_dir: &Path) -> PathBuf {
    if cfg!(target_os = "windows") {
        resource_dir.join(DIR_PYTHON).join("python.exe")
    } else {
        resource_dir.join(DIR_PYTHON).join("bin").join("python3")
    }
}

/// 返回内置 Node 解释器的绝对路径（仅做布局推导，不保证存在）。
pub fn node_exe(resource_dir: &Path) -> PathBuf {
    if cfg!(target_os = "windows") {
        resource_dir.join(DIR_NODE).join("node.exe")
    } else {
        resource_dir.join(DIR_NODE).join("bin").join("node")
    }
}

/// tsx 入口的查找与开发态回落（随包优先、回落记 warn），顺序与理由见该文件头注释。
/// 拆成子文件是为了让本文件只管路径布局，查找策略和它的单测放在一起。
#[path = "runtime_bin_tsx.rs"]
mod tsx;

/// 随包 Skill TypeScript 运行时根目录（`<resource>/skill-runtime`）：构建期按
/// `src-tauri/resources/skill-runtime/package-lock.json` 钉死版本预装 tsx 与 esbuild，
/// 随安装包分发并签名，运行期不现装。安装目录里这一层整个归安装器所有：覆盖安装前由
/// NSIS 整目录重置（`StablEdgeResetBundledSkillRuntime`），不留旧版文件。
pub fn skill_runtime_dir(resource_dir: &Path) -> PathBuf {
    resource_dir.join(DIR_SKILL_RUNTIME)
}

/// 固定打包的 tsx CLI 入口。Skill TypeScript 不得调用项目 `npx` 或 node_modules。
pub fn tsx_entry(resource_dir: &Path) -> PathBuf {
    tsx::tsx_cli_under(&skill_runtime_dir(resource_dir))
}

/// 解析 tsx 入口：随包优先；随包缺失时回落源码树里的预装副本、再回落仓库根
/// node_modules（都只在开发机上存在），并记一条 warn。哪里都没有时返回随包路径，
/// 由调用方按缺失处理（`resource_check` 报缺、`skill_script` 拒绝运行）。
pub fn resolve_tsx_entry(resource_dir: &Path) -> PathBuf {
    tsx::resolve(&tsx_entry(resource_dir))
}

/// 解析受控 Bash。Windows 只接受 Git for Windows 的标准完整安装布局，不查 PATH；
/// macOS 固定系统 `/bin/bash`。
#[allow(clippy::needless_return)]
pub fn bash_exe() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut candidates = Vec::new();
        if let Some(program_files) = std::env::var_os("ProgramFiles") {
            candidates.push(
                PathBuf::from(program_files)
                    .join("Git")
                    .join("bin")
                    .join("bash.exe"),
            );
        }
        if let Some(program_files_x86) = std::env::var_os("ProgramFiles(x86)") {
            candidates.push(
                PathBuf::from(program_files_x86)
                    .join("Git")
                    .join("bin")
                    .join("bash.exe"),
            );
        }
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            candidates.push(
                PathBuf::from(local_app_data)
                    .join("Programs")
                    .join("Git")
                    .join("bin")
                    .join("bash.exe"),
            );
        }
        return candidates.into_iter().find_map(|candidate| {
            let canonical = candidate.canonicalize().ok()?;
            let root = canonical.parent()?.parent()?;
            if root.join("cmd").join("git.exe").is_file()
                && root.join("usr").join("bin").is_dir()
                && root.join("mingw64").is_dir()
            {
                Some(strip_verbatim_prefix(canonical))
            } else {
                None
            }
        });
    }
    #[cfg(target_os = "macos")]
    {
        let candidate = PathBuf::from("/bin/bash");
        return candidate.is_file().then_some(candidate);
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        None
    }
}

/// 返回内置便携 git 的绝对路径（仅做布局推导，不保证存在）。
pub fn git_exe(resource_dir: &Path) -> PathBuf {
    if cfg!(target_os = "windows") {
        resource_dir.join(DIR_GIT).join("cmd").join("git.exe")
    } else {
        resource_dir.join(DIR_GIT).join("bin").join("git")
    }
}

/// 返回内置 ripgrep 可执行文件路径（仅做布局推导，不保证存在）。
pub fn rg_exe(resource_dir: &Path) -> PathBuf {
    resource_dir
        .join(DIR_RIPGREP)
        .join(if cfg!(target_os = "windows") {
            RG_EXE_WINDOWS
        } else {
            RG_EXE_UNIX
        })
}

/// 返回随包 ffmpeg 路径（只做布局推导）。没有系统 PATH 回退：系统里的 ffmpeg 许可和组件都不可控。
pub fn ffmpeg_exe(resource_dir: &Path) -> PathBuf {
    resource_dir
        .join(DIR_FFMPEG)
        .join(if cfg!(target_os = "windows") {
            FFMPEG_EXE_WINDOWS
        } else {
            FFMPEG_EXE_UNIX
        })
}

/// 解析 ripgrep 可执行文件：优先内置资源，dev 下缺失时回退系统 PATH。
pub fn resolve_rg(resource_dir: &Path) -> Option<PathBuf> {
    let bundled = rg_exe(resource_dir);
    if bundled.exists() {
        return Some(bundled);
    }
    find_on_path(if cfg!(target_os = "windows") {
        RG_EXE_WINDOWS
    } else {
        RG_EXE_UNIX
    })
}

fn find_on_path(exe_name: &str) -> Option<PathBuf> {
    let path = std::env::var_os(ENV_PATH)?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(exe_name))
        .find(|candidate| candidate.exists())
}

/// agent shell 子进程 PATH 需要前置的内置 runtime 目录（按优先级）。
///
/// 顺序即优先级：bundled Python 在最前，保证 `python` / `pip` 命中内置完整
/// CPython（自带 pip），而不是用户机器上可能残缺的 Anaconda / embeddable。
pub fn shell_path_prefix_dirs(resource_dir: &Path) -> Vec<PathBuf> {
    if cfg!(target_os = "windows") {
        vec![
            resource_dir.join(DIR_PYTHON),
            resource_dir.join(DIR_PYTHON).join("Scripts"),
            resource_dir.join(DIR_NODE),
            resource_dir.join(DIR_GIT).join("cmd"),
        ]
    } else {
        vec![
            resource_dir.join(DIR_PYTHON).join("bin"),
            resource_dir.join(DIR_NODE).join("bin"),
            resource_dir.join(DIR_GIT).join("bin"),
        ]
    }
}

/// 构造 Agent 子进程（终端、shell_execute、任务节点）的 PATH 值。
///
/// 顺序语义：
/// 1. 内置 runtime（python / node / git）——保证解释器命中内置完整运行时；
/// 2. 应用自有命令目录（[`agent_cli_dirs`]：npm-global 受开关控制、cli-bin 放已启用 CLI 的 shim）；
/// 3. `existing_path` 原值——用户自装工具兜底。
///
/// 只挑选**实际存在**的目录前置；仅作用于调用方的子进程。按用户配置启动或探测的地方（MCP、
/// CLI 检测、cli_install）用另一种顺序，见 `runtime_path::compose_search_path`。
pub fn build_agent_shell_path(
    resource_dir: &Path,
    user_root: &Path,
    existing_path: Option<&OsStr>,
) -> OsString {
    let include = AGENT_PATH_INCLUDES_NPM_GLOBAL;
    build_agent_shell_path_with(resource_dir, user_root, existing_path, include)
}

/// [`build_agent_shell_path`] 的参数化版本，测试用它覆盖开关的两种取值。
pub fn build_agent_shell_path_with(
    resource_dir: &Path,
    user_root: &Path,
    existing_path: Option<&OsStr>,
    include_npm_global: bool,
) -> OsString {
    // 防御性剥离 verbatim 前缀：PATH 里的 `\\?\D:\...` 对 node / cmd 等
    // 消费方不可解析（调用方通常已在入口清洗，这里兜底）。
    let mut entries: Vec<PathBuf> = shell_path_prefix_dirs(resource_dir)
        .into_iter()
        .chain(agent_cli_dirs(user_root, include_npm_global))
        .map(strip_verbatim_prefix)
        .filter(|p| p.exists())
        .collect();

    if let Some(existing) = existing_path {
        entries.extend(std::env::split_paths(existing));
    }

    // join_paths 按平台分隔符（Windows `;` / Unix `:`）拼接，避免手写分隔符魔法值。
    std::env::join_paths(entries)
        .unwrap_or_else(|_| existing_path.unwrap_or_default().to_os_string())
}

#[cfg(test)]
#[path = "runtime_bin_tests.rs"]
mod tests;
