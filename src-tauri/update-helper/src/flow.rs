//! 主流程。一个函数，顺序和 main.rs 文件头那张表一一对应，**先后不能调**。
//!
//! 要守住的两条：
//!
//! - 第 5 步（验签）通过之前，不调任何外部程序去碰这个文件，也不解析它的内容；
//! - 任何一步失败都直接到第 9 步，安装（install.rs 里唯一的那一处）一次都不会被调用。
//!   flow_tests.rs 对每一个会失败的步骤各有一条用例守这一条。
//!
//! 「碰系统」的动作经 [`System`] 接口走，路径的根在 [`Layout`] 里，所以整条流程可以不用
//! 管理员身份、不真装任何东西地测。

use std::ffi::OsString;

use crate::args;
use crate::identity;
use crate::install;
use crate::package;
use crate::report::{Failure, Outcome, Report};
use crate::staging;
use crate::sys::{take_run_lock, Layout, RunLockError, System};
use crate::verify;

const NO_PUBKEY: Failure = Failure::new(
    Outcome::BadSystemState,
    "这个构建没有内置公钥，不能安装更新",
);

/// 一次调用带进来的全部东西。调用方给的每一样都不可信。
#[derive(Debug)]
pub struct Request<'a> {
    /// 本进程的有效用户。
    pub euid: u32,
    /// 环境变量 `PKEXEC_UID` 的原文，没有就是 `None`。
    pub pkexec_uid: Option<OsString>,
    /// 命令行，不含程序名。
    pub raw_args: Vec<OsString>,
    /// 内置的公钥。`None` 表示这个构建没带公钥，一律拒绝。
    pub pubkey: Option<&'a str>,
    /// 安装包大小上限。
    pub max_package_bytes: u64,
}

/// 跑完整条流程，返回要写给宿主的结果。临时目录和锁在返回之前已经清掉、放开（第 9 步），
/// 写结果、退出由 main.rs 做。
pub fn run(request: Request<'_>, layout: &Layout, system: &dyn System) -> Report {
    steps(request, layout, system).unwrap_or_else(Report::failure)
}

fn steps(request: Request<'_>, layout: &Layout, system: &dyn System) -> Result<Report, Failure> {
    // 第 0 步：身份、发起人、参数。
    let caller = identity::identify(request.euid, request.pkexec_uid.as_deref())?;
    let parsed = args::parse(request.raw_args)?;
    let pubkey = request.pubkey.ok_or(NO_PUBKEY)?;

    // 第 1 步：清环境。
    system.scrub_environment();

    // 第 2 步：加锁。这个值活到函数结束，比下面的临时目录晚放开。
    let _run_lock = take_run_lock(&layout.lock_file).map_err(|error| match error {
        RunLockError::Busy => Failure::new(Outcome::AlreadyRunning, "已有一个安装在进行"),
        RunLockError::Unavailable => Failure::new(Outcome::BadSystemState, "取不了自己的锁"),
    })?;

    // 第 3 步：管理员目录。
    staging::prepare_admin_dirs(layout)?;

    // 第 4 步：把包拿进管理员目录。之后只用拷贝，调用方的路径不再碰。
    // `staged` 被丢掉时临时目录一起删掉，所以下面任何一步提前返回都不会留下东西。
    // 打开的那一下按发起人的身份判权限，开完就换回管理员（staging.rs）。
    let (source, size) = staging::open_callers_file(
        system,
        layout,
        &parsed.package,
        caller,
        request.max_package_bytes,
    )?;
    let mut staged = staging::copy_into_admin_dir(system, layout, source, size)?;

    // 第 5 步：验签。在这一行通过之前，没有任何外部程序碰过这份文件。
    verify::verify_file(pubkey, &parsed.signature, staged.package())?;

    // 第 6 步：核对包。
    let plan = package::inspect(system, layout, &mut staged)?;

    // 第 7、8 步：安装，装完再查一次。
    let report = install::install_and_confirm(system, &plan, staged.package(), staged.dir())?;

    // 第 9 步：函数返回时 `staged`、`_run_lock` 依次丢掉（先删临时目录，再放锁）。
    Ok(report)
}

#[cfg(test)]
#[path = "flow_outcome_tests.rs"]
mod outcome_tests;
#[cfg(test)]
#[path = "flow_tests.rs"]
mod tests;
