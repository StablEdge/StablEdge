//! 关闭继承的文件描述符，然后 execv 目标程序；外层执行 bwrap 也走这里
//! （外层带显式环境，用 execve）。

use std::ffi::{CString, OsString};
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use crate::error::SbxError;

/// 预先转换好的 exec 参数。
///
/// 在设置 rlimit 之前就准备好：rlimit 现在是 exec 前倒数第二步（只剩信号复位），
/// RLIMIT_AS 很小时之后的大块分配可能失败，而 Rust 分配失败会直接 abort，
/// 拿不到约定的退出码。所以 rlimit 之后的步骤都不应再分配大块内存。
#[derive(Debug)]
pub struct ExecPlan {
    path: CString,
    argv: Vec<CString>,
    /// `None`：继承当前环境（execv）。内层用它：外层已经用干净的环境启动了 bwrap，
    /// bwrap 又原样传给内层，内层再传给目标程序。
    /// `Some`：只用这些 "NAME=VALUE"（execve），外层执行 bwrap 时用，见 env_pass.rs。
    env: Option<Vec<CString>>,
}

fn to_cstring(bytes: &[u8], what: &str) -> Result<CString, SbxError> {
    CString::new(bytes).map_err(|_| SbxError::ArgsInvalid(format!("{what}里含有 NUL 字节")))
}

impl ExecPlan {
    /// argv[0] 用程序路径本身，和 shell 直接执行绝对路径时一致。
    pub fn prepare(program: &Path, args: &[OsString]) -> Result<Self, SbxError> {
        let path = to_cstring(program.as_os_str().as_bytes(), "程序路径")?;
        let mut argv = Vec::with_capacity(args.len() + 1);
        argv.push(path.clone());
        for arg in args {
            argv.push(to_cstring(arg.as_bytes(), "程序参数")?);
        }
        Ok(ExecPlan {
            path,
            argv,
            env: None,
        })
    }

    /// argv（含 argv[0]）由调用方给出。外层执行 bwrap 时用：argv[0] 写 "bwrap"，
    /// 和在 shell 里直接敲 bwrap 时一致。
    pub fn with_argv(program: &Path, argv: &[OsString]) -> Result<Self, SbxError> {
        let path = to_cstring(program.as_os_str().as_bytes(), "程序路径")?;
        let mut converted = Vec::with_capacity(argv.len());
        for arg in argv {
            converted.push(to_cstring(arg.as_bytes(), "程序参数")?);
        }
        Ok(ExecPlan {
            path,
            argv: converted,
            env: None,
        })
    }

    /// 和 `with_argv` 相同，但执行时只用 `env` 里的变量（每项拼成 "NAME=VALUE"），
    /// 不继承当前环境。`env` 为空时目标程序拿到的是空环境。
    pub fn with_argv_env(
        program: &Path,
        argv: &[OsString],
        env: &[(OsString, OsString)],
    ) -> Result<Self, SbxError> {
        let mut plan = Self::with_argv(program, argv)?;
        let mut entries = Vec::with_capacity(env.len());
        for (name, value) in env {
            let mut entry = Vec::with_capacity(name.len() + value.len() + 1);
            entry.extend_from_slice(name.as_bytes());
            entry.push(b'=');
            entry.extend_from_slice(value.as_bytes());
            entries.push(to_cstring(&entry, "环境变量")?);
        }
        plan.env = Some(entries);
        Ok(plan)
    }
}

/// 关掉 3 号及以上的所有描述符，防止宿主或外层不小心漏进来的描述符
/// （日志文件、socket、Landlock 规则集等）被目标程序拿去用。
pub fn close_inherited_fds() -> Result<(), SbxError> {
    // close_range(2)：Linux 5.9 起可用。libc crate 只在 glibc 目标上导出这个函数，
    // musl 上没有，所以统一走 syscall。
    // SAFETY: 参数都是整数；关掉的描述符此后不再被本进程使用。
    let rc = unsafe {
        libc::syscall(
            libc::SYS_close_range,
            3 as libc::c_uint,
            libc::c_uint::MAX,
            0 as libc::c_uint,
        )
    };
    if rc == 0 {
        return Ok(());
    }
    let first_err = io::Error::last_os_error();
    close_listed_fds().map_err(|e| {
        SbxError::FdCloseFailed(format!(
            "close_range 失败（{first_err}），逐个关闭也失败：{e}"
        ))
    })
}

/// 退路：按 /proc/self/fd 的列表逐个关闭。Landlock 要求 5.13 以上内核，
/// 正常走不到这里；万一走到，读 /proc 需要调用方给了 `--ro /proc`。
fn close_listed_fds() -> io::Result<()> {
    // 先把编号全部收集起来再关：边遍历边关会把 read_dir 自己的描述符也关掉。
    let mut fds = Vec::new();
    for entry in std::fs::read_dir("/proc/self/fd")? {
        let entry = entry?;
        if let Some(fd) = entry
            .file_name()
            .to_str()
            .and_then(|s| s.parse::<i32>().ok())
        {
            if fd >= 3 {
                fds.push(fd);
            }
        }
    }
    for fd in fds {
        // SAFETY: 只关闭整数描述符；read_dir 用过的那个此时已关闭，再关只会得到
        // EBADF，忽略即可。
        unsafe {
            libc::close(fd);
        }
    }
    Ok(())
}

/// 把 CString 列表转成以 NULL 结尾的指针数组。指针的有效期跟着 `items`。
fn null_terminated(items: &[CString]) -> Vec<*const libc::c_char> {
    let mut ptrs: Vec<*const libc::c_char> = items.iter().map(|a| a.as_ptr()).collect();
    ptrs.push(std::ptr::null());
    ptrs
}

/// 有显式环境时调 execve，否则调 execv（继承当前 environ）。成功时不会返回；
/// 返回值是失败时的 errno，由调用方决定错误码。
pub fn execv_raw(plan: &ExecPlan) -> io::Error {
    let argv = null_terminated(&plan.argv);
    match &plan.env {
        Some(env) => {
            let envp = null_terminated(env);
            // SAFETY: path、argv、env 里的 CString 在调用期间都由 plan 持有，
            // 两个指针数组都以 NULL 结尾，且在调用期间存活。
            unsafe {
                libc::execve(plan.path.as_ptr(), argv.as_ptr(), envp.as_ptr());
            }
        }
        None => {
            // SAFETY: path 和 argv 里的 CString 在调用期间都由 plan 持有，指针数组以 NULL 结尾。
            unsafe {
                libc::execv(plan.path.as_ptr(), argv.as_ptr());
            }
        }
    }
    io::Error::last_os_error()
}

/// 执行目标程序。成功时不会返回；返回值就是失败原因。
pub fn exec(plan: &ExecPlan) -> SbxError {
    let err = execv_raw(plan);
    let shown = plan.path.to_string_lossy().into_owned();
    match err.raw_os_error() {
        Some(libc::ENOENT) | Some(libc::ENOTDIR) => {
            SbxError::ExecNotFound(format!("目标程序不存在 {shown}：{err}"))
        }
        // EACCES 也包括 Landlock 拒绝执行（路径没被 --rx 覆盖）。
        Some(libc::EACCES) | Some(libc::EPERM) | Some(libc::ENOEXEC) => {
            SbxError::ExecDenied(format!("目标程序无法执行 {shown}：{err}"))
        }
        _ => SbxError::ExecFailed(format!("执行 {shown} 失败：{err}")),
    }
}
