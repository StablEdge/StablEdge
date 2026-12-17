//! 安装计划：校验输入 → 定位安装器（绝对路径）→ 套命令模板 → 风险码。preview 与 commit 共用。
//!
//! 运行环境（可用来源、PATH、应用自带 Python 目录、npm 全局 prefix、pip 落点、安装脚本开关、系统包管理器）经
//! [`InstallEnv`] 注入，测试不依赖本机装了什么。这台机器上没有的来源一律 `LOCAL_CLI_INSTALL_FAILED`
//! （可用来源是数据，见 [`available_sources`]）。pip 的落点见 [`super::pip_env`]，系统包管理器见
//! [`super::system_pkg`]。

use super::super::codes::CliResult;
use super::super::validate;
use super::constants::{
    RunScripts, BATCH_EXTENSIONS, CLI_INSTALLER_ALLOWLIST, CLI_INSTALL_RUN_SCRIPTS_DEFAULT,
    ENV_LOCALAPPDATA, NPM_PROGRAM, NPX_PROGRAM, PROGRAM_EXTENSIONS, SOURCE_NPM, SOURCE_PIP,
    SOURCE_SYSTEM, SOURCE_WINGET, WINDOWS_APPS_DIR_NAME, WINDOWS_APPS_SEGMENTS, WINGET_EXE_FILE,
    WINGET_PROGRAM,
};
use super::package::{self, failed, InstallMode};
use super::pip_env::{py_env_python, PipEnv};
use super::platform::available_sources;
use super::system_pkg::{self, SystemPkg};
use super::template;
use super::token::PendingInstall;
use crate::cli::exe_name::resolve_executable_on_disk;
use crate::mcp::constants_launch::{CMD_UNSAFE_CHARS, ENV_PATH, ENV_PATHEXT, PATH_LIST_SEPARATOR};
use crate::runtime_bin::npm_global_dir;
use crate::runtime_path::compose_search_path;
use std::path::{Path, PathBuf};

/// 计划依赖的运行环境（全部可注入）。
#[derive(Debug, Clone)]
pub struct InstallEnv {
    /// 这台机器上能用的安装来源（来源名）；不在其中的来源一律拒绝。
    pub sources: &'static [&'static str],
    pub path_var: Option<String>,
    pub pathext: Option<String>,
    pub local_app_data: Option<String>,
    /// 应用自带 Python 所在目录：pip 不直接往它里面装（装进应用目录会随升级丢失）。
    pub bundled_python_dir: Option<PathBuf>,
    /// pip 的落点和所用的解释器。
    pub pip: PipEnv,
    /// npm 全局安装的 prefix（`<user_root>/runtime/npm-global`），以命令行 `--prefix` 传给 npm。
    pub npm_prefix: PathBuf,
    /// 安装包资源目录：判断已有条目是否装在内置运行时（旧位置），重新安装时改登记到新位置。
    pub resource_dir: Option<PathBuf>,
    pub run_scripts: RunScripts,
    /// 这台机器上的系统包管理器（提权程序和安装器）；没有时为 None。
    pub system: Option<SystemPkg>,
}

impl InstallEnv {
    /// 宿主进程的真实环境。安装器按「系统 → npm 全局 prefix → 内置运行时」查找：用户自己装的
    /// npm / python 优先，没有时才用内置 npm（prefix 由 `--prefix` 固定，用哪个 npm 都装到同一处）。
    pub fn system(resource_dir: &Path, user_root: &Path) -> Self {
        let bundled = crate::runtime_bin::python_exe(resource_dir);
        let host = std::env::var_os(ENV_PATH);
        let search = compose_search_path(host.as_deref(), user_root, Some(resource_dir));
        let bundled_python_dir = bundled.parent().map(Path::to_path_buf);
        let sources = available_sources();
        // 来源清单里没有系统包管理器时不去探测机器。
        let system = sources
            .contains(&SOURCE_SYSTEM)
            .then(system_pkg::detect)
            .flatten();
        Self {
            sources,
            path_var: search.into_string().ok(),
            pathext: std::env::var(ENV_PATHEXT).ok(),
            local_app_data: std::env::var(ENV_LOCALAPPDATA).ok(),
            bundled_python_dir,
            pip: PipEnv::system(bundled, user_root),
            npm_prefix: npm_global_dir(user_root),
            resource_dir: Some(resource_dir.to_path_buf()),
            run_scripts: CLI_INSTALL_RUN_SCRIPTS_DEFAULT,
            system,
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
    let source = source_name(mode);
    if !env.sources.contains(&source) {
        return Err(failed(format!(
            "installing CLI tools with `{source}` is not supported on this computer"
        )));
    }
    validate::name(name).map_err(|error| failed(error.message))?;
    let package = package::package(mode, raw_package)?;
    let program = program(mode, env)?;
    let targets = template::Targets {
        npm_prefix: &env.npm_prefix,
        pip: env.pip.target(),
    };
    let args = match (mode, env.system.as_ref()) {
        (InstallMode::System, Some(system)) => system_pkg::args(system, &package),
        _ => template::args(mode, &package, env.run_scripts, targets),
    };
    // 每种安装方式都有参数；空参数绝不执行（提权程序不带参数会直接开一个管理员身份的 shell）。
    if args.is_empty() {
        return Err(failed("installer arguments are empty"));
    }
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
        InstallMode::System => SOURCE_SYSTEM,
    }
}

fn not_found(installer: &str) -> crate::cli::codes::CliError {
    failed(format!(
        "installer `{installer}` was not found on this computer; install it first or add the CLI manually"
    ))
}

fn no_system() -> crate::cli::codes::CliError {
    failed(
        "no system package manager with a graphical administrator prompt was found on this \
         computer; use another source, or ask the user to install the package themselves",
    )
}

fn program(mode: InstallMode, env: &InstallEnv) -> CliResult<PathBuf> {
    let on_path = |command: &str| {
        resolve_executable_on_disk(command, env.path_var.as_deref(), env.pathext.as_deref())
    };
    match mode {
        InstallMode::Winget => on_path(WINGET_PROGRAM)
            .or_else(|| winget_alias(env))
            .ok_or_else(|| not_found(WINGET_PROGRAM)),
        InstallMode::NpmGlobal => on_path(NPM_PROGRAM).ok_or_else(|| not_found(NPM_PROGRAM)),
        InstallMode::Npx => on_path(NPX_PROGRAM).ok_or_else(|| not_found(NPX_PROGRAM)),
        InstallMode::Pip => match &env.pip {
            PipEnv::UserSite { python_file } => {
                python_on_path(env, python_file).ok_or_else(|| not_found(python_file))
            }
            PipEnv::AppEnv { base_python, dir } if base_python.is_file() => Ok(py_env_python(dir)),
            PipEnv::AppEnv { .. } => Err(failed(
                "the Python runtime bundled with the app was not found; reinstall the app",
            )),
        },
        InstallMode::System => env
            .system
            .as_ref()
            .map(|system| system.elevator.clone())
            .ok_or_else(no_system),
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

/// PATH 里第一个真正的解释器（文件名 `python_file`）：跳过商店别名目录和应用自带的 Python。
fn python_on_path(env: &InstallEnv, python_file: &str) -> Option<PathBuf> {
    env.path_var
        .as_deref()?
        .split(PATH_LIST_SEPARATOR)
        .map(str::trim)
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .filter(|dir| !is_excluded_python_dir(dir, env))
        .map(|dir| dir.join(python_file))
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
    if program.is_absolute() && allowed {
        Ok(())
    } else {
        Err(failed(format!(
            "installer `{}` is not allowlisted",
            program.display()
        )))
    }
}
