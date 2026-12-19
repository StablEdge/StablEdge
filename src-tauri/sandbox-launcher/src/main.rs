//! stabledge-sandbox：Linux 沙箱启动器。
//!
//! 外层 `run` 子命令（见 outer.rs）拼好 bubblewrap 命令行后用干净的环境 execve 成
//! bwrap，由 bwrap 做命名空间隔离；本文件实现的 `inner` 子命令运行在 bubblewrap
//! 里面，按固定顺序给自己加上 no_new_privs、Landlock、seccomp，关掉多余的描述符，
//! 设 rlimit，恢复信号状态，最后 execv 目标程序。顺序不能调：
//! - no_new_privs 是非 root 进程施加 Landlock / seccomp 的前提；
//! - seccomp 放在 Landlock 之后，保证前面各步用到的系统调用不受过滤器影响；
//! - 关描述符放在 Landlock、seccomp 之后，此时规则集等描述符都已用完；
//! - rlimit 放在关描述符之后：之前各步要分配内存、开描述符（Landlock 要为每条
//!   规则打开路径，seccomp 要编译 BPF），RLIMIT_AS / RLIMIT_DATA 很小时它们会失败，
//!   而 Rust 分配失败会直接 abort，拿不到约定的退出码；RLIMIT_NPROC 不影响这些步骤，
//!   但和其他上限放在一起更好管；
//! - 信号复位紧挨着 execv：恢复 SIGPIPE 的默认处理后，启动器自己再往断开的管道写
//!   报错信息会被 SIGPIPE 杀掉，所以它之后只剩 execv。execv 失败时仍要写一行报错，
//!   若宿主已经关掉了 stderr 的读端，进程会以 SIGPIPE 结束而不是约定的退出码。
//!
//! 第三个子命令 `probe`（见 probe.rs）不运行目标程序，只报告这台机器上沙箱能不能用。
//!
//! 和 AppArmor 配置的约定（配置和安装脚本在 `apparmor/`，见那里的 README.md）：限制
//! user namespace 的系统上，本程序靠一份按路径登记的配置才建得了命名空间。用户改过那份
//! 配置时，升级不会替换它，所以新版启动器必须能在所有发过的旧配置下工作：只依赖
//! 「登记路径是 `/usr/bin/stabledge-sandbox`」和「准许建 user namespace」这两样，不得
//! 多依赖配置里的别的规则，安装路径也不能改。哪一版做不到，那一版的安装脚本必须强制
//! 替换配置并当场说明。
//!
//! 只支持 Linux x86_64：seccomp 规则按 x86_64 调用号写死，换架构必须重新核对。

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod args;
#[cfg(all(test, target_os = "linux", target_arch = "x86_64"))]
mod bpf_test_vm;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod bwrap_cmd;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod bwrap_features;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod env_pass;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod error;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod exec;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod landlock_rules;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod mask;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod outer;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod probe;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod probe_sys;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod rlimit;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod run_args;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod seccomp_install;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod seccomp_rules;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod seccomp_rules_listen;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod seccomp_x32;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod shm_dir;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod signals;

/// `--version` 输出的那一行（不含换行）。`probe` 的自检拿沙箱里的输出和它比对。
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const VERSION_LINE: &str = concat!("stabledge-sandbox ", env!("CARGO_PKG_VERSION"));

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod linux_main {
    use std::convert::Infallible;
    use std::ffi::OsString;
    use std::io::Write;

    use crate::args::parse_inner;
    use crate::error::SbxError;
    use crate::exec::{close_inherited_fds, exec, ExecPlan};
    use crate::{landlock_rules, outer, probe, rlimit, seccomp_install, signals, VERSION_LINE};

    fn set_no_new_privs() -> Result<(), SbxError> {
        // SAFETY: prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) 只改本进程的标志位。
        // 后两个参数必须为 0，否则内核返回 EINVAL。
        let rc = unsafe {
            libc::prctl(
                libc::PR_SET_NO_NEW_PRIVS,
                1 as libc::c_ulong,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
                0 as libc::c_ulong,
            )
        };
        if rc != 0 {
            let err = std::io::Error::last_os_error();
            return Err(SbxError::NoNewPrivsFailed(format!(
                "prctl(PR_SET_NO_NEW_PRIVS) 失败：{err}"
            )));
        }
        Ok(())
    }

    /// `inner` 子命令：成功时 execv 不返回，所以返回类型里只有错误。
    fn run_inner(raw: Vec<OsString>) -> Result<Infallible, SbxError> {
        // 1. 解析参数（顺带把 execv 参数准备好，见 ExecPlan 的说明）。
        let args = parse_inner(raw)?;
        let plan = ExecPlan::prepare(&args.program, &args.program_args)?;
        // 2. no_new_privs：之后 setuid 程序不能再提权，也是非 root 安装 seccomp 的前提。
        set_no_new_privs()?;
        // 3. Landlock：内核不支持时这里直接报错返回。
        landlock_rules::apply(&args)?;
        // 4. seccomp 三个过滤器。
        seccomp_install::apply(args.net)?;
        // 5. 关掉 3 号及以上的描述符。
        close_inherited_fds()?;
        // 6. 资源上限（为什么放在这里见文件头）。
        rlimit::apply(&args)?;
        // 7. 恢复 SIGPIPE 的默认处理、清空信号屏蔽字。
        signals::reset()?;
        // 8. 执行目标程序。
        Err(exec(&plan))
    }

    fn print_version() -> ! {
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{VERSION_LINE}");
        let _ = out.flush();
        std::process::exit(0)
    }

    pub fn main() {
        let mut argv = std::env::args_os().skip(1);
        let Some(command) = argv.next() else {
            SbxError::ArgsInvalid("缺少子命令（inner / run / probe / --version）".to_string())
                .report_and_exit();
        };
        let rest: Vec<OsString> = argv.collect();
        let result = match command.to_str() {
            Some("--version") if rest.is_empty() => print_version(),
            Some("--version") => Err(SbxError::ArgsInvalid(
                "--version 不接受其他参数".to_string(),
            )),
            Some("inner") => run_inner(rest),
            Some("run") => outer::run_outer(rest),
            Some("probe") => probe::run_probe(rest),
            _ => Err(SbxError::ArgsInvalid(format!(
                "无法识别的子命令：{}",
                command.to_string_lossy()
            ))),
        };
        match result {
            Ok(never) => match never {},
            Err(err) => err.report_and_exit(),
        }
    }
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn main() {
    linux_main::main();
}

/// 其他平台只编出一个报错退出的空壳，让 Windows / macOS 上对这个 crate
/// 做 `cargo check` 时不会因为找不到 Linux 专属符号而报一堆错。
#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
fn main() {
    use std::io::Write;
    let mut err = std::io::stderr().lock();
    let _ = writeln!(
        err,
        "stabledge-sandbox: SBX_PLATFORM_UNSUPPORTED: 只支持 Linux x86_64"
    );
    std::process::exit(125);
}
