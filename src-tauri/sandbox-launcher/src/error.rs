//! 启动器的错误类型、稳定错误码和退出码。
//!
//! # 契约
//!
//! - 错误码是给宿主解析 stderr 用的契约，只能新增，不能改名或改含义。
//!   命令行参数同样只增不改：在线更新替换了启动器之后、应用重启之前，
//!   是旧宿主在调新启动器。
//!
//! # 使用限制
//!
//! 错误码只用来展示和诊断，宿主**不得**拿它作降级依据，比如看到
//! `SBX_LANDLOCK_UNAVAILABLE` 就改用不带沙箱的方式运行。原因：
//! - 这一行写在 stderr 上，内层失败时它和目标程序共用同一个输出流，目标程序
//!   完全可以伪造一行一模一样的输出，再以 125 退出；
//! - 「沙箱建不起来就不加沙箱」等于把安全性交给了能让沙箱失败的人。
//!
//! 是否支持沙箱应当在运行任何目标程序之前单独探测（`probe` 子命令），
//! 按探测结果决定功能开关；运行中的失败一律当作失败处理。

use std::fmt;
use std::io::Write;

/// 启动器自身失败的退出码。选 125 是沿用 `env` / `timeout` 等工具的惯例：
/// 126、127 留给「目标程序无权执行 / 不存在」，其余值都可能是目标程序自己的退出码。
pub const EXIT_LAUNCHER_FAILED: i32 = 125;
/// 目标程序存在但无权执行。
pub const EXIT_CANNOT_EXECUTE: i32 = 126;
/// 目标程序不存在。
pub const EXIT_NOT_FOUND: i32 = 127;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SbxError {
    /// 命令行参数不合法。
    ArgsInvalid(String),
    /// `run` / `inner` 收到一个写法像选项名、但自己不认识的参数（判断见 args.rs）。典型情形是宿主比
    /// 启动器新，带了这一版还没有的选项。说明里只放选项名本身，不加别的字：宿主把它校验后记进日志，
    /// 好知道是哪个选项对不上。退出码和别的自身失败一样是 125，不另开：别的值都可能是目标程序
    /// 自己的退出码，宿主分不清。
    ArgUnknown(String),
    /// 子命令保留但还没实现。三个子命令现在都已实现，没有地方再构造它；错误码是
    /// 契约、只增不改，旧宿主可能还认这个码，所以保留，以后新增保留子命令时再用。
    #[allow(dead_code)]
    NotImplemented(String),
    /// setrlimit 失败。
    RlimitFailed(String),
    /// prctl(PR_SET_NO_NEW_PRIVS) 失败。
    NoNewPrivsFailed(String),
    /// 内核不支持或没开 Landlock，规则完全没有生效。
    LandlockUnavailable(String),
    /// Landlock 规则构造或施加失败（包括规则路径不存在）。
    LandlockFailed(String),
    /// seccomp 过滤器编译或安装失败。
    SeccompFailed(String),
    /// 关闭继承的文件描述符失败。
    FdCloseFailed(String),
    /// 目标程序不存在。
    ExecNotFound(String),
    /// 目标程序存在但无权执行（包括被 Landlock 拒绝执行）。
    ExecDenied(String),
    /// execv 目标程序的其他失败。
    ExecFailed(String),
    /// 固定候选路径上都没有 bubblewrap。
    BwrapNotFound(String),
    /// bubblewrap 不是 root 所有的、不可被他人改写的普通文件，或无法检查。
    BwrapUntrusted(String),
    /// execve bubblewrap 失败。
    BwrapExecFailed(String),
    /// 取不到启动器自身的绝对路径（内层要在沙箱里重新执行它）。
    SelfPathFailed(String),
    /// exec 前恢复 SIGPIPE 或清空信号屏蔽字失败。
    SignalResetFailed(String),
    /// 取不到 bubblewrap 的版本，或版本号看不懂（要靠版本决定用哪些选项，见 bwrap_features.rs）。
    BwrapVersionUnknown(String),
    /// `--shm-dir` 给的目录不能用：不存在、不是目录、不是空的、在内存文件系统上，或无法检查
    /// （见 shm_dir.rs）。
    ShmDirInvalid(String),
}

impl SbxError {
    /// 稳定错误码（大写蛇形）。
    pub fn code(&self) -> &'static str {
        match self {
            SbxError::ArgsInvalid(_) => "SBX_ARGS_INVALID",
            SbxError::ArgUnknown(_) => "SBX_ARG_UNKNOWN",
            SbxError::NotImplemented(_) => "SBX_NOT_IMPLEMENTED",
            SbxError::RlimitFailed(_) => "SBX_RLIMIT_FAILED",
            SbxError::NoNewPrivsFailed(_) => "SBX_NO_NEW_PRIVS_FAILED",
            SbxError::LandlockUnavailable(_) => "SBX_LANDLOCK_UNAVAILABLE",
            SbxError::LandlockFailed(_) => "SBX_LANDLOCK_FAILED",
            SbxError::SeccompFailed(_) => "SBX_SECCOMP_FAILED",
            SbxError::FdCloseFailed(_) => "SBX_FD_CLOSE_FAILED",
            SbxError::ExecNotFound(_) => "SBX_EXEC_NOT_FOUND",
            SbxError::ExecDenied(_) => "SBX_EXEC_DENIED",
            SbxError::ExecFailed(_) => "SBX_EXEC_FAILED",
            SbxError::BwrapNotFound(_) => "SBX_BWRAP_NOT_FOUND",
            SbxError::BwrapUntrusted(_) => "SBX_BWRAP_UNTRUSTED",
            SbxError::BwrapExecFailed(_) => "SBX_BWRAP_EXEC_FAILED",
            SbxError::SelfPathFailed(_) => "SBX_SELF_PATH_FAILED",
            SbxError::SignalResetFailed(_) => "SBX_SIGNAL_RESET_FAILED",
            SbxError::BwrapVersionUnknown(_) => "SBX_BWRAP_VERSION_UNKNOWN",
            SbxError::ShmDirInvalid(_) => "SBX_SHM_DIR_INVALID",
        }
    }

    /// 进程退出码。
    pub fn exit_code(&self) -> i32 {
        match self {
            SbxError::ExecNotFound(_) => EXIT_NOT_FOUND,
            SbxError::ExecDenied(_) => EXIT_CANNOT_EXECUTE,
            _ => EXIT_LAUNCHER_FAILED,
        }
    }

    /// 给人看的说明。
    pub fn message(&self) -> &str {
        match self {
            SbxError::ArgsInvalid(m)
            | SbxError::ArgUnknown(m)
            | SbxError::NotImplemented(m)
            | SbxError::RlimitFailed(m)
            | SbxError::NoNewPrivsFailed(m)
            | SbxError::LandlockUnavailable(m)
            | SbxError::LandlockFailed(m)
            | SbxError::SeccompFailed(m)
            | SbxError::FdCloseFailed(m)
            | SbxError::ExecNotFound(m)
            | SbxError::ExecDenied(m)
            | SbxError::ExecFailed(m)
            | SbxError::BwrapNotFound(m)
            | SbxError::BwrapUntrusted(m)
            | SbxError::BwrapExecFailed(m)
            | SbxError::SelfPathFailed(m)
            | SbxError::SignalResetFailed(m)
            | SbxError::BwrapVersionUnknown(m)
            | SbxError::ShmDirInvalid(m) => m,
        }
    }

    /// 向 stderr 写一行 `stabledge-sandbox: <错误码>: <说明>` 后退出。
    ///
    /// 不用 `eprintln!`：它在写失败时会 panic，而 release 下 panic 是 abort，
    /// 会把约定的退出码变成 SIGABRT。说明里的换行替换掉，保证「一行」的契约。
    pub fn report_and_exit(&self) -> ! {
        let line = format!(
            "stabledge-sandbox: {}: {}\n",
            self.code(),
            self.message().replace(['\n', '\r'], " ")
        );
        let mut stderr = std::io::stderr().lock();
        let _ = stderr.write_all(line.as_bytes());
        let _ = stderr.flush();
        std::process::exit(self.exit_code())
    }
}

impl fmt::Display for SbxError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code(), self.message())
    }
}
