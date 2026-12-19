//! 第 0、1 步里和身份有关的部分：确认自己是管理员身份、认出是谁发起的、清环境。
//!
//! 发起人只认数字 uid（pkexec 放在环境变量 `PKEXEC_UID` 里），不按名字查用户：静态链接后
//! 那一类函数要在运行时再去加载系统的库（见 main.rs 文件头）。
//!
//! 不支持用 sudo 直接调：那样没有 `PKEXEC_UID`，认不出该收谁的文件。

use std::ffi::OsStr;

use crate::constants::{ROOT_UID, UMASK};
use crate::report::{Failure, Outcome};

/// uid 最多这么多位十进制数字（32 位无符号整数的位数）。
const UID_MAX_DIGITS: usize = 10;

/// 发起这次安装的用户。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Caller {
    pub uid: u32,
}

fn bad(reason: &'static str) -> Failure {
    Failure::new(Outcome::BadRequest, reason)
}

/// 本进程的有效用户。
pub fn effective_uid() -> u32 {
    // SAFETY: geteuid 没有参数，不会失败。
    unsafe { libc::geteuid() }
}

/// 核对身份（纯函数，两样东西都由调用方读好传进来）：有效用户必须是 root，`PKEXEC_UID`
/// 必须是十进制整数。
pub fn identify(euid: u32, pkexec_uid: Option<&OsStr>) -> Result<Caller, Failure> {
    if euid != ROOT_UID {
        return Err(bad("要经 pkexec 以管理员身份运行"));
    }
    let Some(raw) = pkexec_uid else {
        return Err(bad("没有 PKEXEC_UID，只支持经 pkexec 调用"));
    };
    let uid = raw
        .to_str()
        .filter(|text| !text.is_empty() && text.len() <= UID_MAX_DIGITS)
        .filter(|text| text.bytes().all(|byte| byte.is_ascii_digit()))
        .and_then(|text| text.parse::<u32>().ok())
        .ok_or_else(|| bad("PKEXEC_UID 不是十进制整数"))?;
    Ok(Caller { uid })
}

/// 清空本进程的全部环境变量，把文件创建掩码设成 [`UMASK`]。
///
/// 之后起的每个子进程环境都是新建的（sys.rs），这里再清一遍本进程的，是不让任何一个库函数
/// 读到调用方给的变量。只能在还没有第二个线程的时候调（主流程开头）。
pub fn scrub_environment() {
    // SAFETY: clearenv 改的是进程全局的环境表，调用时本进程只有主线程一个线程。
    // 返回值非 0 只在内存不够时出现，这时环境表保持原样；子进程的环境不依赖它，所以不处理。
    let _ = unsafe { libc::clearenv() };
    // SAFETY: umask 只换掉进程的文件创建掩码，不会失败。
    let _ = unsafe { libc::umask(UMASK) };
}

#[cfg(test)]
#[path = "identity_tests.rs"]
mod tests;
