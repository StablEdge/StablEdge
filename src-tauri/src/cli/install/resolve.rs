//! 安装计划：校验输入 → 定位安装器（绝对路径）→ 套命令模板 → 风险码。preview 与 commit 共用。
//!
//! 运行环境（是否 Windows、PATH、应用自带 Python 目录、npm 全局 prefix、安装脚本开关）经
//! [`InstallEnv`] 注入，测试不依赖本机装了什么。非 Windows 一律 `LOCAL_CLI_INSTALL_FAILED`（W4b 只支持 Windows）。
//! macOS 例外：`windows == false` 时安装器改由 `macos` 子模块（`resolve_macos.rs`）定位，其余流程与校验不变。

use super::super::codes::CliResult;
use super::super::validate;
use super::constants::{
    RunScripts, BATCH_EXTENSIONS, CLI_INSTALLER_ALLOWLIST, CLI_INSTALL_RUN_SCRIPTS_DEFAULT,
    ENV_LOCALAPPDATA, NPM_PROGRAM, NPX_PROGRAM, PROGRAM_EXTENSIONS, PYTHON_EXE_FILE, SOURCE_NPM,
    SOURCE_PIP, SOURCE_WINGET, WINDOWS_APPS_DIR_NAME, WINDOWS_APPS_SEGMENTS, WINGET_EXE_FILE,
    WINGET_PROGRAM,
};
use super::package::{self, failed, InstallMode};
use super::template;
use super::token::PendingInstall;
use crate::cli::exe_name::resolve_executable_on_disk;
use crate::mcp::constants_launch::{CMD_UNSAFE_CHARS, ENV_PATH, ENV_PATHEXT, PATH_LIST_SEPARATOR};
use crate::runtime_bin::npm_global_dir;
use crate::runtime_path::compose_search_path;
use std::path::{Path, PathBuf};

#[cfg(target_os = "macos")]
#[path = "resolve_macos.rs"]
pub(crate) mod macos;

/// 计划依赖的运行环境（全部可注入）。
#[derive(Debug, Clone)]
pub struct InstallEnv {
    pub windows: bool,
    pub path_var: Option<String>,
    pub pathext: Option<String>,
    pub local_app_data: Option<String>,
    /// 应用自带 Python 所在目录：pip 不用它装（装进应用目录会随升级丢失）。
    pub bundled_python_dir: Option<PathBuf>,
    /// npm 全局安装的 prefix（`<user_root>/runtime/npm-global`），以命令行 `--prefix` 传给 npm。
    pub npm_prefix: PathBuf,
    /// 安装包资源目录：判断已有条目是否装在内置运行时（旧位置），重新安装时改登记到新位置。
    pub resource_dir: Option<PathBuf>,
    pub run_scripts: RunScripts,
}

impl InstallEnv {
    /// 宿主进程的真实环境。安装器按「系统 → npm 全局 prefix → 内置运行时」查找：用户自己装的
    /// npm / python 优先，没有时才用内置 npm（prefix 由 `--prefix` 固定，用哪个 npm 都装到同一处）。
    pub fn system(resource_dir: &Path, user_root: &Path) -> Self {
        let bundled = crate::runtime_bin::python_exe(resource_dir);
        let host = std::env::var_os(ENV_PATH);
        // macOS：从访达启动时进程 PATH 只有系统目录，合并登录 shell 的 PATH（Homebrew / nvm 装的 npm、python3）。
        #[cfg(target_os = "macos")]
        let host = macos::merged_host_path(host);
        let search = compose_search_path(host.as_deref(), user_root, Some(resource_dir));
        Self {
            windows: cfg!(windows),
            path_var: search.into_string().ok(),
            pathext: std::env::var(ENV_PATHEXT).ok(),
            local_app_data: std::env::var(ENV_LOCALAPPDATA).ok(),
            bundled_python_dir: bundled.parent().map(Path::to_path_buf),
            npm_prefix: npm_global_dir(user_root),
            resource_dir: Some(resource_dir.to_path_buf()),
            run_scripts: CLI_INSTALL_RUN_SCRIPTS_DEFAULT,
        }
    }
}

/// 一次安装的完整计划；`args` 与 `program` 就是审批卡上显示、commit 时执行的内容。
pub fn plan(
    name: &str,
    mode: InstallMode,
    raw_package: &str,
    env: &InstallEnv,
) -> CliResult<PendingInstall> {
    if !env.windows && !cfg!(target_os = "macos") {
        return Err(failed("installing CLI tools is only supported on Windows"));
    }
    validate::name(name).map_err(|error| failed(error.message))?;
    let package = package::package(mode, raw_package)?;
    let program = program(mode, env)?;
    let args = template::args(mode, &package, env.run_scripts, &env.npm_prefix);
    check_batch_args(&program, &args)?;
    check_allowlisted(mode, &program)?;
    Ok(PendingInstall {
        name: name.to_owned(),
        mode,
        package,
        program: program.display().to_string(),
        args,
    })
}

pub fn source_name(mode: InstallMode) -> &'static str {
    match mode {
        InstallMode::Winget => SOURCE_WINGET,
        InstallMode::NpmGlobal | InstallMode::Npx => SOURCE_NPM,
        InstallMode::Pip => SOURCE_PIP,
    }
}

fn not_found(installer: &str) -> crate::cli::codes::CliError {
    failed(format!(
        "installer `{installer}` was not found on this computer; install it first or add the CLI manually"
    ))
}

fn program(mode: InstallMode, env: &InstallEnv) -> CliResult<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        if !env.windows {
            return macos::program(mode, env);
        }
    }
    let on_path = |command: &str| {
        resolve_executable_on_disk(command, env.path_var.as_deref(), env.pathext.as_deref())
    };
    match mode {
        InstallMode::Winget => on_path(WINGET_PROGRAM)
            .or_else(|| winget_alias(env))
            .ok_or_else(|| not_found(WINGET_PROGRAM)),
        InstallMode::NpmGlobal => on_path(NPM_PROGRAM).ok_or_else(|| not_found(NPM_PROGRAM)),
        InstallMode::Npx => on_path(NPX_PROGRAM).ok_or_else(|| not_found(NPX_PROGRAM)),
        InstallMode::Pip => python_on_path(env).ok_or_else(|| not_found(PYTHON_EXE_FILE)),
    }
}

/// winget 常只以商店别名存在：`is_file` 对别名（重解析点）可能为假，退一步只看它存不存在。
fn winget_alias(env: &InstallEnv) -> Option<PathBuf> {
    let mut path = PathBuf::from(env.local_app_data.as_deref()?);
    path.extend(WINDOWS_APPS_SEGMENTS);
    path.push(WINGET_EXE_FILE);
    let exists = path.is_file() || std::fs::symlink_metadata(&path).is_ok();
    exists.then_some(path)
}

fn is_excluded_python_dir(dir: &Path, env: &InstallEnv) -> bool {
    let store_alias = dir.components().any(|part| {
        part.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(WINDOWS_APPS_DIR_NAME)
    });
    let bundled = env
        .bundled_python_dir
        .as_deref()
        .is_some_and(|bundled| same_dir(dir, bundled));
    store_alias || bundled
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        p.display()
            .to_string()
            .trim_end_matches(['\\', '/'])
            .to_ascii_lowercase()
    };
    norm(a) == norm(b)
}

/// PATH 里第一个真正的 `python.exe`：跳过商店别名目录和应用自带的 Python。
fn python_on_path(env: &InstallEnv) -> Option<PathBuf> {
    env.path_var
        .as_deref()?
        .split(PATH_LIST_SEPARATOR)
        .map(str::trim)
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .filter(|dir| !is_excluded_python_dir(dir, env))
        .map(|dir| dir.join(PYTHON_EXE_FILE))
        .find(|candidate| candidate.is_file())
}

/// `.cmd` / `.bat` 由标准库按批处理规则转义参数；不安全字符（`"` `%` `!` 换行等）直接拒绝。
fn check_batch_args(program: &Path, args: &[String]) -> CliResult<()> {
    let batch = program
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| BATCH_EXTENSIONS.iter().any(|b| b.eq_ignore_ascii_case(ext)));
    if batch && args.iter().any(|arg| arg.contains(CMD_UNSAFE_CHARS)) {
        return Err(failed(
            "installer arguments contain characters unsafe for a batch entry",
        ));
    }
    Ok(())
}

/// 去掉 Windows 可执行后缀后的小写程序名。
pub fn program_stem(program: &Path) -> String {
    let file = program
        .file_name()
        .map(|name| name.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    PROGRAM_EXTENSIONS
        .iter()
        .find_map(|ext| file.strip_suffix(ext).map(str::to_owned))
        .unwrap_or(file)
}

/// 解析出的程序必须是绝对路径，且在该来源的安装器白名单里（防御：定位逻辑出错时不执行别的程序）。
pub fn check_allowlisted(mode: InstallMode, program: &Path) -> CliResult<()> {
    let source = source_name(mode);
    let stem = program_stem(program);
    let allowed = CLI_INSTALLER_ALLOWLIST
        .iter()
        .find(|(name, _)| *name == source)
        .is_some_and(|(_, programs)| programs.contains(&stem.as_str()));
    // macOS：pip 用 `python3`。
    #[cfg(target_os = "macos")]
    let allowed = allowed || macos::extra_allowlisted(source, &stem);
    if program.is_absolute() && allowed {
        Ok(())
    } else {
        Err(failed(format!(
            "installer `{}` is not allowlisted",
            program.display()
        )))
    }
}
