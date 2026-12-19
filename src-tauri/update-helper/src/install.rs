//! 第 7、8 步：等包管理器空闲、安装、装完再查一次。
//!
//! **全程序调包管理器安装的地方只有这里的一处**（[`install_and_confirm`] 里的
//! `system.install`）。走到这里之前，签名、包名、架构、版本都已经核对过。
//!
//! 几条不能改的做法：
//!
//! - 安装不设超时、不杀进程：包管理器装到一半被杀比等着更糟。所以「别人正在装」不靠计时
//!   杀进程解决，而是调包管理器之前自己先看锁（只查不取），等不到就不调。
//! - 成败不看包管理器输出里有什么字，也不只看退出码：装完一律再查一次已装的版本和状态，
//!   按 [`conclude`] 那张表下结论。
//! - 安装命令里不带允许降级、跳过签名检查的选项。用户自己把 dnf 的签名检查打开了、又没
//!   导入我们的公钥时，dnf 会失败，这里照实报，不替用户绕过。

use std::ffi::OsString;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Duration;

use crate::constants::{
    APT_GET, APT_LOCK_TIMEOUT_SECS, CHILD_DEBIAN_FRONTEND, DNF, ENV_DEBIAN_FRONTEND,
    INSTALL_LOG_NAME, PKG_LOCK_POLL_SECS, PKG_LOCK_WAIT_SECS,
};
use crate::constants_cmd::{
    APT_INSTALL_ARGS, APT_LOCK_TIMEOUT_KEY, APT_OPTION_ARG, DEB_BUSY_LOCKS, DNF_INSTALL_ARGS,
    INSTALL_LOG_TAIL_BYTES, RPM_BUSY_LOCKS,
};
use crate::package::{query_installed, Installed, Plan};
use crate::package_parse::PkgKind;
use crate::report::{Failure, Outcome, Report};
use crate::sys::System;

/// 一条安装命令：程序、参数、在固定环境之外另加的环境变量。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallCommand {
    pub program: &'static str,
    pub args: Vec<OsString>,
    pub extra_env: Vec<(&'static str, &'static str)>,
}

/// 拼安装命令。`package` 是管理员目录里那份拷贝的绝对路径（小程序自己生成的，带扩展名）。
pub fn install_command(kind: PkgKind, package: &Path) -> InstallCommand {
    match kind {
        PkgKind::Deb => {
            let mut args: Vec<OsString> = APT_INSTALL_ARGS.iter().map(OsString::from).collect();
            args.push(OsString::from(APT_OPTION_ARG));
            args.push(OsString::from(format!(
                "{APT_LOCK_TIMEOUT_KEY}={APT_LOCK_TIMEOUT_SECS}"
            )));
            args.push(package.as_os_str().to_owned());
            InstallCommand {
                program: APT_GET,
                args,
                extra_env: vec![(ENV_DEBIAN_FRONTEND, CHILD_DEBIAN_FRONTEND)],
            }
        }
        PkgKind::Rpm => {
            let mut args: Vec<OsString> = DNF_INSTALL_ARGS.iter().map(OsString::from).collect();
            args.push(package.as_os_str().to_owned());
            InstallCommand {
                program: DNF,
                args,
                extra_env: Vec::new(),
            }
        }
    }
}

/// 等到没有别人锁着包管理器。每 `PKG_LOCK_POLL_SECS` 秒看一次，最多等 `PKG_LOCK_WAIT_SECS`
/// 秒；到时还被占着返回 `false`。两种包各看哪个文件、实测到什么程度，见 constants_cmd.rs 的
/// `DEB_BUSY_LOCKS`、`RPM_BUSY_LOCKS`。
pub fn wait_until_free(system: &dyn System, kind: PkgKind) -> bool {
    let locks = match kind {
        PkgKind::Deb => DEB_BUSY_LOCKS,
        PkgKind::Rpm => RPM_BUSY_LOCKS,
    };
    let held = || {
        locks
            .iter()
            .any(|lock| system.lock_is_held(Path::new(lock)))
    };
    let polls = PKG_LOCK_WAIT_SECS / PKG_LOCK_POLL_SECS;
    for _ in 0..polls {
        if !held() {
            return true;
        }
        system.sleep(Duration::from_secs(PKG_LOCK_POLL_SECS));
    }
    !held()
}

/// 装完以后下结论（纯函数）。`exit_ok` 是包管理器的退出码是不是 0，`after` 是装完再查到的。
///
/// | 查到的 | 结论 |
/// |---|---|
/// | 装好的，版本等于包的版本 | 成功（退出码非 0 也算：apt 在装完以后跑的别人的钩子失败、rpm 的安装后脚本失败，都是这种）|
/// | 装好的，版本还是原来的 | 没装上，旧版还在（退出码是 0 也算）|
/// | 其余：状态不是装好的、查不到、查出两个版本、版本既不是原来的也不是包的 | 装到一半 |
pub fn conclude(plan: &Plan, after: &Installed) -> Outcome {
    match after {
        Installed::Healthy(id) if *id == plan.candidate => Outcome::Ok,
        Installed::Healthy(id) if *id == plan.before => Outcome::InstallFailed,
        _ => Outcome::InstallIncomplete,
    }
}

/// 读包管理器输出的最后一段。读不了就当没有输出。
fn read_log_tail(log: &Path) -> Vec<u8> {
    let mut tail = Vec::new();
    let Ok(mut file) = File::open(log) else {
        return tail;
    };
    let length = file.metadata().map(|meta| meta.len()).unwrap_or_default();
    let start = length.saturating_sub(INSTALL_LOG_TAIL_BYTES);
    if file.seek(SeekFrom::Start(start)).is_ok() {
        let _ = file.take(INSTALL_LOG_TAIL_BYTES).read_to_end(&mut tail);
    }
    tail
}

/// 第 7、8 步。`package` 是拷贝的路径，`scratch` 是它所在的临时目录。
pub fn install_and_confirm(
    system: &dyn System,
    plan: &Plan,
    package: &Path,
    scratch: &Path,
) -> Result<Report, Failure> {
    if !wait_until_free(system, plan.kind) {
        return Err(Failure::new(
            Outcome::PkgManagerBusy,
            "系统正在安装别的软件，等了很久仍被占用",
        ));
    }
    let command = install_command(plan.kind, package);
    let log = scratch.join(INSTALL_LOG_NAME);
    let exit_ok = system.install(command.program, &command.args, &command.extra_env, &log);
    let after = query_installed(system, plan.kind, scratch);
    let report = match (conclude(plan, &after), exit_ok) {
        (Outcome::Ok, true) => Report::success(),
        (Outcome::Ok, false) => Report::with_detail(
            Outcome::Ok,
            "包管理器报了错，但新版本已经装好",
            &read_log_tail(&log),
        ),
        (Outcome::InstallFailed, _) => Report::with_detail(
            Outcome::InstallFailed,
            "没装上，旧版本还在",
            &read_log_tail(&log),
        ),
        _ => Report::with_detail(Outcome::InstallIncomplete, "装到一半", &read_log_tail(&log)),
    };
    Ok(report)
}

#[cfg(test)]
#[path = "install_confirm_tests.rs"]
mod confirm_tests;
#[cfg(test)]
#[path = "install_tests.rs"]
mod tests;
