//! macOS：cli_install 的「定位安装器」这一层（保护清单 §83）。
//!
//! Windows 流程原样复用：preview 校验并签一次性票据 → 审批卡 → commit 凭票据重新解析、逐字比对程序与参数
//! → 全局安装锁 → 执行（不经 shell、stdin 置空、cwd 为新建的空临时目录、超时回收）→ 定位 → 登记（新条目停用）。
//! 安全校验（绝对路径、安装器白名单、包名规则）也照旧，这里只替换「解析出要执行哪个程序」：
//!
//! - npm 全局 / npx：搜索 PATH 上第一个**可执行**的 `npm` / `npx`。搜索 PATH 是「宿主 PATH + 登录 shell
//!   PATH → npm 全局 prefix → 内置 node」：从访达 / 程序坞启动时进程 PATH 只有系统目录，Homebrew、nvm
//!   装的 npm 都在登录 shell 的 PATH 里（见 [`crate::macos_login_path`]），所以先把它合并进宿主段；
//! - pip：PATH 上第一个可执行的 `python3`（`python3 -m pip install --user …`）。跳过应用自带的 Python
//!   （装进应用目录会随升级丢失），以及没装命令行工具时的 `/usr/bin/python3`——那只是个引导桩，
//!   一运行就弹「安装命令行开发者工具」；
//! - winget：macOS 没有，返回明确错误。Homebrew 暂不作为 cli_install 的来源（要新增来源值，牵动 sidecar 的
//!   工具参数、审批卡的来源校验与文案），错误里按本机有没有 brew 提示用户自己在终端 `brew install`。
//!
//! 以 `resolve::macos` 子模块挂载（`#[path]`，只在 macOS 编译）。只在 `InstallEnv.windows == false` 时走这里；
//! 已有单测把 `windows` 设为 true，在 mac 上跑仍按 Windows 规则解析（不变）。

use super::InstallEnv;
use crate::cli::codes::{CliError, CliResult};
use crate::cli::install::constants::{NPM_PROGRAM, NPX_PROGRAM, SOURCE_PIP};
use crate::cli::install::package::{failed, InstallMode};
use crate::mcp::constants_launch::PATH_LIST_SEPARATOR;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// pip 用的解释器名（macOS 不提供 `python` 命令）。
pub(super) const PYTHON3_PROGRAM: &str = "python3";
/// 系统自带的 `python3`：装了命令行工具（或 Xcode）时转给它们的 Python，没装时只是安装引导桩。
const SYSTEM_PYTHON3_STUB: &str = "/usr/bin/python3";
/// 命令行工具 / Xcode 自带 Python 的位置：任一存在，`/usr/bin/python3` 才是能用的解释器。
const DEVELOPER_PYTHON3: &[&str] = &[
    "/Library/Developer/CommandLineTools/usr/bin/python3",
    "/Applications/Xcode.app/Contents/Developer/usr/bin/python3",
];
/// Homebrew 的两处默认位置（Apple 芯片 / Intel）。目前只用于错误提示，不执行。
const HOMEBREW_CANDIDATES: &[&str] = &["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];
/// macOS 额外放行的安装器程序名（来源名 → 程序名），与 `CLI_INSTALLER_ALLOWLIST` 合并判断。
const EXTRA_ALLOWLIST: &[(&str, &[&str])] = &[(SOURCE_PIP, &[PYTHON3_PROGRAM])];
/// 安装后定位用：pip `--user` 的脚本目录。macOS 的 Python（python.org / Homebrew / 命令行工具，均为
/// framework 构建）是 `~/Library/Python/X.Y/bin`，非 framework 构建是 `~/.local/bin`，都等于 `<userbase>/bin`；
/// Windows 用的 `nt_user` 方案在这里会算出错误的目录。
pub(crate) const PIP_USER_SCRIPTS_ARGS: &[&str] = &[
    "-c",
    "import os,site;print(os.path.join(site.getuserbase(),'bin'))",
];
/// 可执行位（任一 x 位）。
const EXEC_BITS: u32 = 0o111;

/// 宿主 PATH 合并登录 shell 的目录（进程 PATH 在前、去重；从终端启动时原样不变）。
pub(crate) fn merged_host_path(current: Option<OsString>) -> Option<OsString> {
    let dirs = crate::macos_login_path::search_dirs();
    crate::runtime_path::merge_path_dirs(current.as_deref(), &dirs)
}

/// 解析出的程序名是否在 macOS 额外白名单里。
pub(super) fn extra_allowlisted(source: &str, stem: &str) -> bool {
    EXTRA_ALLOWLIST
        .iter()
        .find(|(name, _)| *name == source)
        .is_some_and(|(_, programs)| programs.contains(&stem))
}

/// 按安装方式定位安装器（绝对路径）。
pub(super) fn program(mode: InstallMode, env: &InstallEnv) -> CliResult<PathBuf> {
    match mode {
        InstallMode::Winget => Err(winget_unavailable(homebrew())),
        InstallMode::NpmGlobal => {
            executable_on_path(NPM_PROGRAM, env).ok_or_else(|| not_found(NPM_PROGRAM))
        }
        InstallMode::Npx => {
            executable_on_path(NPX_PROGRAM, env).ok_or_else(|| not_found(NPX_PROGRAM))
        }
        InstallMode::Pip => python3_on_path(env, developer_python3_present())
            .ok_or_else(|| not_found(PYTHON3_PROGRAM)),
    }
}

fn not_found(installer: &str) -> CliError {
    failed(format!(
        "installer `{installer}` was not found on this Mac; install it first (for example with Homebrew) \
         or add the CLI manually"
    ))
}

/// winget 在 macOS 上不存在；按本机有没有 Homebrew 给出下一步。
fn winget_unavailable(brew: Option<PathBuf>) -> CliError {
    let next = match brew {
        Some(path) => format!(
            "Homebrew is installed at `{}`, but cli_install cannot run it yet: ask the user to run \
             `brew install <formula>` in Terminal, then add the CLI in Abilities › CLI",
            path.display()
        ),
        None => {
            "Homebrew is not installed; ask the user to install it from https://brew.sh first, \
                 then run `brew install <formula>` in Terminal and add the CLI in Abilities › CLI"
                .to_owned()
        }
    };
    failed(format!(
        "winget is not available on macOS. Use source `npm` or `pip` instead; {next}"
    ))
}

/// 本机的 Homebrew（只看两处默认位置，不从 PATH 找）。
fn homebrew() -> Option<PathBuf> {
    HOMEBREW_CANDIDATES
        .iter()
        .map(PathBuf::from)
        .find(|path| is_executable_file(path))
}

fn developer_python3_present() -> bool {
    DEVELOPER_PYTHON3
        .iter()
        .any(|path| is_executable_file(Path::new(path)))
}

fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.permissions().mode() & EXEC_BITS != 0)
        .unwrap_or(false)
}

/// 搜索 PATH 里的绝对目录（按顺序；空段、相对段丢掉）。
fn search_dirs(env: &InstallEnv) -> Vec<PathBuf> {
    env.path_var
        .as_deref()
        .unwrap_or_default()
        .split(PATH_LIST_SEPARATOR)
        .map(str::trim)
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .collect()
}

/// PATH 上第一个可执行的 `name`（符号链接按目标判断，返回链接本身的路径，审批卡上显示的就是它）。
fn executable_on_path(name: &str, env: &InstallEnv) -> Option<PathBuf> {
    search_dirs(env)
        .into_iter()
        .map(|dir| dir.join(name))
        .find(|candidate| is_executable_file(candidate))
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| p.display().to_string().trim_end_matches('/').to_owned();
    norm(a).eq_ignore_ascii_case(&norm(b))
}

/// PATH 上第一个能用的 `python3`：跳过内置 Python 目录；`developer_tools` 为假时跳过 `/usr/bin/python3` 引导桩。
fn python3_on_path(env: &InstallEnv, developer_tools: bool) -> Option<PathBuf> {
    let bundled = env.bundled_python_dir.as_deref();
    search_dirs(env)
        .into_iter()
        .filter(|dir| !bundled.is_some_and(|bundled| same_dir(dir, bundled)))
        .map(|dir| dir.join(PYTHON3_PROGRAM))
        .filter(|candidate| developer_tools || candidate != Path::new(SYSTEM_PYTHON3_STUB))
        .find(|candidate| is_executable_file(candidate))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::codes::LOCAL_CLI_INSTALL_FAILED;
    use crate::cli::install::constants::CLI_INSTALL_RUN_SCRIPTS_DEFAULT;
    use crate::cli::install::resolve::{check_allowlisted, plan};
    use std::os::unix::fs::PermissionsExt;

    const EXEC_MODE: u32 = 0o755;
    const PLAIN_MODE: u32 = 0o644;

    fn write(dir: &Path, name: &str, mode: u32) -> PathBuf {
        let file = dir.join(name);
        std::fs::write(&file, b"#!/bin/sh\n").expect("write");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(mode)).expect("chmod");
        file
    }

    fn env_with(dirs: &[&Path], root: &Path) -> InstallEnv {
        let joined: Vec<String> = dirs.iter().map(|dir| dir.display().to_string()).collect();
        InstallEnv {
            windows: false,
            path_var: Some(joined.join(PATH_LIST_SEPARATOR.to_string().as_str())),
            pathext: None,
            local_app_data: None,
            bundled_python_dir: None,
            npm_prefix: crate::runtime_bin::npm_global_dir(root),
            resource_dir: None,
            run_scripts: CLI_INSTALL_RUN_SCRIPTS_DEFAULT,
        }
    }

    /// npm 全局：解析到 PATH 上可执行的 npm（绝对路径），参数与 Windows 同一模板（带 --prefix）。
    #[test]
    fn mac_npm_global_plan_uses_the_executable_npm_on_path() {
        let (bin, root) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let npm = write(bin.path(), NPM_PROGRAM, EXEC_MODE);
        let env = env_with(&[bin.path()], root.path());
        let pending = plan("tsc", InstallMode::NpmGlobal, "typescript", &env).expect("plan");
        assert_eq!(pending.program, npm.display().to_string());
        assert_eq!(pending.args.last().map(String::as_str), Some("typescript"));
        assert!(pending.args.contains(&"--prefix".to_owned()));
    }

    /// 没有可执行位的同名文件不算安装器；PATH 里靠后的可执行版本胜出。
    #[test]
    fn mac_non_executable_installers_are_skipped() {
        let (a, b, root) = (
            tempfile::tempdir().unwrap(),
            tempfile::tempdir().unwrap(),
            tempfile::tempdir().unwrap(),
        );
        write(a.path(), NPX_PROGRAM, PLAIN_MODE);
        let good = write(b.path(), NPX_PROGRAM, EXEC_MODE);
        let env = env_with(&[a.path(), b.path()], root.path());
        assert_eq!(program(InstallMode::Npx, &env).expect("npx"), good);
        let only_plain = env_with(&[a.path()], root.path());
        let error = program(InstallMode::Npx, &only_plain).expect_err("not executable");
        assert_eq!(error.code, Some(LOCAL_CLI_INSTALL_FAILED));
    }

    /// pip：跳过内置 Python 目录，用系统里的 python3；`python3` 在 macOS 白名单里。
    #[test]
    fn mac_pip_uses_python3_outside_the_bundled_runtime() {
        let (bundled, user_py, root) = (
            tempfile::tempdir().unwrap(),
            tempfile::tempdir().unwrap(),
            tempfile::tempdir().unwrap(),
        );
        write(bundled.path(), PYTHON3_PROGRAM, EXEC_MODE);
        let wanted = write(user_py.path(), PYTHON3_PROGRAM, EXEC_MODE);
        let mut env = env_with(&[bundled.path(), user_py.path()], root.path());
        env.bundled_python_dir = Some(bundled.path().join(""));
        assert_eq!(python3_on_path(&env, true), Some(wanted.clone()));
        let pending = plan("http", InstallMode::Pip, "httpie", &env).expect("plan");
        assert_eq!(pending.program, wanted.display().to_string());
        assert_eq!(&pending.args[..2], ["-m", "pip"]);
        assert!(check_allowlisted(InstallMode::Pip, &wanted).is_ok());
        env.path_var = Some(bundled.path().display().to_string());
        assert_eq!(python3_on_path(&env, true), None);
    }

    /// 没装命令行工具时 `/usr/bin/python3` 只是引导桩，不选它。
    #[test]
    fn mac_system_python3_stub_needs_developer_tools() {
        let root = tempfile::tempdir().unwrap();
        let env = env_with(&[Path::new("/usr/bin")], root.path());
        assert_eq!(python3_on_path(&env, false), None);
        if is_executable_file(Path::new(SYSTEM_PYTHON3_STUB)) {
            assert_eq!(
                python3_on_path(&env, true),
                Some(PathBuf::from(SYSTEM_PYTHON3_STUB))
            );
        }
    }

    /// winget 在 macOS 上给明确错误，不签票；按有没有 brew 给不同的下一步。
    #[test]
    fn mac_winget_is_rejected_with_a_next_step() {
        let root = tempfile::tempdir().unwrap();
        let env = env_with(&[], root.path());
        let error = plan("gh", InstallMode::Winget, "GitHub.cli", &env).expect_err("winget");
        assert_eq!(error.code, Some(LOCAL_CLI_INSTALL_FAILED));
        assert!(error.message.contains("winget is not available on macOS"));
        let with_brew = winget_unavailable(Some(PathBuf::from("/opt/homebrew/bin/brew")));
        assert!(with_brew.message.contains("/opt/homebrew/bin/brew"));
        let without = winget_unavailable(None);
        assert!(without.message.contains("https://brew.sh"));
    }

    /// 白名单：python3 只对 pip 放行，不会被当成 npm 安装器。
    #[test]
    fn mac_extra_allowlist_is_scoped_to_pip() {
        assert!(extra_allowlisted(SOURCE_PIP, PYTHON3_PROGRAM));
        assert!(!extra_allowlisted("npm", PYTHON3_PROGRAM));
        assert!(!extra_allowlisted(SOURCE_PIP, "python3.12"));
        let python3 = Path::new("/opt/homebrew/bin/python3");
        assert!(check_allowlisted(InstallMode::NpmGlobal, python3).is_err());
        assert!(check_allowlisted(InstallMode::Pip, Path::new("python3")).is_err());
    }
}
