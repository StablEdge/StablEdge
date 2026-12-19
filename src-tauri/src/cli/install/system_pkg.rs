//! 系统包管理器来源（`source = system`）的数据和纯函数：用哪个提权程序、认哪些安装器、各自的固定参数、
//! 包名规则、时限、提权程序退出码的含义。这里不写发行版名：机器上有哪个安装器就用哪个，提权程序或
//! 安装器任一找不到，这台机器就没有这个来源（[`detect`]）。
//!
//! 最终执行的命令是 `<提权程序> <安装器绝对路径> <固定参数…> <包名>`，审批卡上逐字显示。
//!
//! - 提权程序和安装器只在 [`SYSTEM_PROGRAM_DIRS`] 里找，不看 PATH：PATH 里可能有用户可写的目录，
//!   放在那里的同名程序会被以管理员身份执行。
//! - 一次只装一个包，只从系统已经配好的软件源装；安装器要卸掉已有软件才能装时放弃（见
//!   [`SYSTEM_INSTALLERS`] 的固定参数）。不刷新软件源，不提供卸载。
//! - 密码框由系统的授权服务弹在这台电脑的屏幕上，应用不经手密码。

use super::super::codes::CliResult;
use super::constants::{
    PACKAGE_MAX_LEN, RISK_CANNOT_BE_CANCELLED, RISK_NEEDS_ADMIN, RISK_STAYS_IN_SYSTEM,
};
use super::package::failed;
use std::path::PathBuf;

/// 带图形授权的提权程序。
pub const ELEVATOR_PROGRAM: &str = "pkexec";

/// 只在这些系统目录里找提权程序和安装器（按顺序）；装好后也先在这里找命令。
pub const SYSTEM_PROGRAM_DIRS: &[&str] = &["/usr/bin", "/usr/sbin", "/bin", "/sbin"];

/// 提权程序的工作目录。安装进程可能在我们不再等它之后继续跑，工作目录不能是用完就删的临时目录。
pub const SYSTEM_INSTALL_WORKDIR: &str = "/";

/// 这个来源固定带的风险码，审批卡上逐条显示。
pub const SYSTEM_RISKS: &[&str] = &[
    RISK_NEEDS_ADMIN,
    RISK_STAYS_IN_SYSTEM,
    RISK_CANNOT_BE_CANCELLED,
];

/// 一种系统安装器：程序名，以及包名之前的固定参数。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SystemInstaller {
    pub program: &'static str,
    pub args_head: &'static [&'static str],
}

/// 认的安装器，按顺序取机器上找到的第一个。
///
/// - `apt-get`：别的安装占着锁时最多等 60 秒（`DPkg::Lock::Timeout`）；包名只按名字找，不当成通配符或
///   正则去匹配一批包（`APT::Cmd::Pattern-Only`）；要卸掉已有软件就放弃（`--no-remove`）；已经装了的
///   不升级（`--no-upgrade`）。
/// - `dnf`：不带 `--allowerasing`，要卸掉已有软件时它自己就会放弃。
///
/// 子命令放在固定参数最前面：系统的授权框只显示整条命令开头和结尾各三十多个字符，中间省掉。
/// 子命令在前，框里看得出这是在安装；包名是最后一个参数，框里留得住它的结尾。完整命令以审批卡为准。
pub const SYSTEM_INSTALLERS: &[SystemInstaller] = &[
    SystemInstaller {
        program: "apt-get",
        args_head: &[
            "install",
            "-y",
            "--no-remove",
            "--no-upgrade",
            "-o",
            "DPkg::Lock::Timeout=60",
            "-o",
            "APT::Cmd::Pattern-Only=true",
        ],
    },
    SystemInstaller {
        program: "dnf",
        args_head: &["install", "-y"],
    },
];

/// 包名里除 ASCII 字母数字外允许的字符。空格、通配符、`=`、`/`、`:`、`@`、`~`、`^` 等都不允许：
/// 它们在安装器里表示版本、文件、软件组或一批包。
pub const SYSTEM_PACKAGE_EXTRA_CHARS: &[char] = &['+', '-', '.', '_'];
/// 包名不能以它结尾：有的安装器把「包名加减号」当成卸载这个包。
pub const SYSTEM_PACKAGE_FORBIDDEN_TAIL: char = '-';
/// 以这些结尾（不区分大小写）的参数会被安装器当成本地包文件。
pub const SYSTEM_LOCAL_PACKAGE_SUFFIXES: &[&str] = &[".deb", ".rpm"];

/// 等用户完成管理员授权的上限（秒）：到点还停在密码框，就结束提权程序，按「没完成授权」返回。
pub const SYSTEM_AUTH_TIMEOUT_SECS: u64 = 300;
/// 从发起算起等安装结束的上限（秒）。到点还在装也不结束安装进程，只返回「还在装」。
pub const SYSTEM_INSTALL_TIMEOUT_SECS: u64 = 1800;

/// 提权程序自己的退出码（安装器没有被执行）和含义；其余退出码是安装器的。
pub const ELEVATOR_EXIT_REASONS: &[(i32, &str)] = &[
    (126, "the administrator password prompt was dismissed"),
    (
        127,
        "administrator authorization was not completed (wrong password, this account may not \
         administer the computer, or no desktop session could show the password prompt)",
    ),
];
/// 没完成授权时回给模型的话都带这一句。
pub const NEEDS_PASSWORD_HINT: &str =
    "Someone has to enter the administrator password at this computer (需要在电脑前输入管理员密码)";

/// 这台机器上找到的提权程序和安装器（绝对路径），以及这个安装器的固定参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemPkg {
    pub elevator: PathBuf,
    pub installer: PathBuf,
    pub args_head: &'static [&'static str],
}

fn find_in(dirs: &[PathBuf], program: &str) -> Option<PathBuf> {
    dirs.iter()
        .map(|dir| dir.join(program))
        .find(|path| path.is_file())
}

/// 在给定目录里找提权程序和第一个认识的安装器；任一没有就是 None。目录可注入（测试用临时目录）。
pub fn detect_in(dirs: &[PathBuf]) -> Option<SystemPkg> {
    let elevator = find_in(dirs, ELEVATOR_PROGRAM)?;
    SYSTEM_INSTALLERS.iter().find_map(|known| {
        find_in(dirs, known.program).map(|installer| SystemPkg {
            elevator: elevator.clone(),
            installer,
            args_head: known.args_head,
        })
    })
}

/// 在 [`SYSTEM_PROGRAM_DIRS`] 里找。
pub fn detect() -> Option<SystemPkg> {
    let dirs: Vec<PathBuf> = SYSTEM_PROGRAM_DIRS.iter().map(PathBuf::from).collect();
    detect_in(&dirs)
}

/// 提权程序的参数：安装器绝对路径、固定参数、包名。
pub fn args(system: &SystemPkg, package: &str) -> Vec<String> {
    std::iter::once(system.installer.display().to_string())
        .chain(system.args_head.iter().map(|arg| (*arg).to_owned()))
        .chain(std::iter::once(package.to_owned()))
        .collect()
}

fn package_ok(package: &str) -> bool {
    let lower = package.to_ascii_lowercase();
    let local_file = SYSTEM_LOCAL_PACKAGE_SUFFIXES
        .iter()
        .any(|suffix| lower.ends_with(suffix));
    package.len() <= PACKAGE_MAX_LEN
        && package.starts_with(|c: char| c.is_ascii_alphanumeric())
        && !package.ends_with(SYSTEM_PACKAGE_FORBIDDEN_TAIL)
        && !local_file
        && package
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || SYSTEM_PACKAGE_EXTRA_CHARS.contains(&c))
}

/// 校验系统软件包名；返回原样的包名（不做任何修正）。
pub fn package(package: &str) -> CliResult<String> {
    if package_ok(package) {
        return Ok(package.to_owned());
    }
    Err(failed(format!(
        "package `{package}` is not accepted for the system package manager: use one plain \
         package name ([A-Za-z0-9+._-], starting with a letter or digit, not ending with `-`; \
         no versions, files, paths, URLs or patterns)"
    )))
}

/// 提权程序自己的退出码 → 回给模型的话；不是它的退出码（是安装器的）返回 None。
pub fn elevator_exit_message(exit_code: i32) -> Option<String> {
    let (_, reason) = ELEVATOR_EXIT_REASONS
        .iter()
        .find(|(code, _)| *code == exit_code)?;
    Some(format!(
        "{reason}; nothing was installed. {NEEDS_PASSWORD_HINT}"
    ))
}

/// 授权时限内没人完成授权（提权程序已被结束，密码框随之关闭）。
pub fn not_authorized_message(secs: u64) -> String {
    format!(
        "administrator authorization was not completed within {secs}s; nothing was installed. \
         {NEEDS_PASSWORD_HINT}"
    )
}

/// 到了等待上限还在装：安装进程没有被结束，CLI 没有登记。
pub fn still_running_message(secs: u64) -> String {
    format!(
        "the system package installer was still running after {secs}s. It was not stopped and \
         keeps running in the background; the CLI was not registered. When it finishes, the \
         command can be added in Abilities › CLI"
    )
}
