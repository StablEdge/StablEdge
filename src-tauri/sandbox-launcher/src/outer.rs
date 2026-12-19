//! `run` 子命令（外层）：校验参数，拼出 bubblewrap 命令行，然后用干净的环境
//! execve 成 bwrap。
//! 启动器自己被替换掉，不留父进程；bwrap 建好命名空间后在沙箱里执行
//! 「启动器自身 inner ...」，由内层施加 Landlock 和 seccomp 后再启动目标程序。
//!
//! # 必须守住的安全约束
//!
//! 这个二进制在 Ubuntu 上会被 AppArmor 单独放行创建 user namespace，本机任何
//! 程序都能调用它，所以它不能成为「借它建命名空间」的跳板：
//!
//! 1. `run` 永远经过 `inner`，没有任何选项能跳过内层的 seccomp 和 Landlock。
//!    参数解析不认识的选项一律报错，没有透传 bwrap 选项的途径。
//!    「沙箱里不能再建 user namespace」的第一道是内层 seccomp 里 unshare、clone（命名空间
//!    标志）、clone3、setns 这几条。AppArmor 不算一道：实测（Ubuntu 24.04，内核 6.8，
//!    bubblewrap 0.9.0）沙箱里的目标程序带的仍是启动器的登记标签（`… (unconfined)`），
//!    AppArmor 不拦。第二道是 bwrap 的 `--disable-userns`，只在 bubblewrap 0.8.0 起、且不是
//!    setuid 安装时才有（见 bwrap_features.rs）；Ubuntu 22.04 的 0.6.1 没有这个选项，那里
//!    只有 seccomp 这一道。所以改这几条 seccomp 规则时，仍然要按「唯一一道」的标准审。
//! 2. 永远带 `--cap-drop ALL`，永远不带 `--cap-add`。
//! 3. bwrap 路径写死并做可信检查（root 所有、普通文件、组和其他人不可写），
//!    不查 PATH，不读环境变量，调用方不能指定别的程序来顶替。
//! 4. 用空环境执行 bwrap，只补上 `--env-pass` 点名的变量，不准点名 `LD_*` 和
//!    `GLIBC_TUNABLES`（实测依据见 env_pass.rs）。这只保护「启动器之后」的 bwrap
//!    和沙箱；启动器自己是动态链接时，LD_PRELOAD 在它的 main 之前就已生效，
//!    要靠静态链接来堵（构建命令见 Cargo.toml）。
//!
//! # 宿主侧如何识别失败
//!
//! - 启动器自己失败（参数、点名的变量不合法或没设置、`--shm-dir` 或 `--mask` 的目录不能用、找不到或
//!   不信任 bwrap、取不到 bwrap 的版本、信号复位失败、execve 失败）：退出码 125，
//!   stderr 一行 `stabledge-sandbox: SBX_<码>: <说明>`。
//! - bwrap 建沙箱失败（挂载、命名空间、chdir 等）：此时启动器已经被替换成 bwrap，
//!   管不了它的输出。bwrap 会以退出码 1 结束，并在 stderr 打印一行以 `bwrap: `
//!   开头的说明。宿主应把「退出码 1 且 stderr 第一行以 `bwrap: ` 开头」当作沙箱
//!   建立失败，而不是目标程序的结果（目标程序理论上也能伪造这一行，所以这只能
//!   用来展示和诊断，不能当作安全判断依据）。
//! - 内层失败：退出码 125 / 126 / 127 和 `stabledge-sandbox: ` 开头的一行，经 bwrap 原样传出。
//! - 以上都只用来展示和诊断，不得作为降级依据，见 error.rs 的「使用限制」。

use std::convert::Infallible;
use std::ffi::OsString;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use crate::bwrap_cmd::build_bwrap_argv;
use crate::bwrap_features;
use crate::error::SbxError;
use crate::exec::{execv_raw, ExecPlan};
use crate::run_args::{parse_run, strict_absolute};
use crate::{env_pass, mask, shm_dir, signals};

/// bubblewrap 的候选路径，按顺序找第一个存在的。只写死、不查 PATH：
/// PATH 由调用方控制，查 PATH 等于让调用方指定执行什么程序。
pub const BWRAP_CANDIDATES: [&str; 1] = ["/usr/bin/bwrap"];

/// 组和其他人的写权限位。
const GROUP_OTHER_WRITE: u32 = 0o022;

/// 可信检查（纯函数，方便单元测试）：普通文件、属主 root、组和其他人不可写。
/// 属主或可写位不对，意味着非 root 用户能替换 bwrap，进而以放行了 user namespace
/// 的身份执行任意代码。
pub fn check_bwrap_trust(path: &str, is_file: bool, uid: u32, mode: u32) -> Result<(), SbxError> {
    if !is_file {
        return Err(SbxError::BwrapUntrusted(format!("{path} 不是普通文件")));
    }
    if uid != 0 {
        return Err(SbxError::BwrapUntrusted(format!(
            "{path} 的属主不是 root（uid {uid}）"
        )));
    }
    if mode & GROUP_OTHER_WRITE != 0 {
        return Err(SbxError::BwrapUntrusted(format!(
            "{path} 对组或其他人可写（权限 {:o}）",
            mode & 0o7777
        )));
    }
    Ok(())
}

fn is_not_found(err: &io::Error) -> bool {
    err.kind() == io::ErrorKind::NotFound || err.raw_os_error() == Some(libc::ENOTDIR)
}

/// 查找 bubblewrap 的结果。`run` 只关心能不能用；`probe` 还要报告找到的路径和
/// 是不是 setuid 安装，所以三种情况分开给。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BwrapLookup {
    /// 找到并通过了可信检查。`mode` 是文件的 st_mode。
    Trusted { path: &'static str, mode: u32 },
    /// 候选路径上有东西，但不可信或无法检查。
    Untrusted { path: &'static str, error: SbxError },
    /// 所有候选路径上都没有。
    Missing(SbxError),
}

/// 找到第一个存在的候选路径并做可信检查。存在但不可信时直接给出不可信，不退到
/// 下一个候选：被篡改的 bwrap 应该让人看见，而不是被悄悄绕过。
pub fn lookup_bwrap() -> BwrapLookup {
    for candidate in BWRAP_CANDIDATES {
        // stat 会跟随符号链接：检查的是最终会被执行的那个文件。
        match std::fs::metadata(candidate) {
            Ok(meta) => {
                let mode = meta.mode();
                let checked =
                    check_bwrap_trust(candidate, meta.file_type().is_file(), meta.uid(), mode);
                return match checked {
                    Ok(()) => BwrapLookup::Trusted {
                        path: candidate,
                        mode,
                    },
                    Err(error) => BwrapLookup::Untrusted {
                        path: candidate,
                        error,
                    },
                };
            }
            Err(err) if is_not_found(&err) => {}
            Err(err) => {
                return BwrapLookup::Untrusted {
                    path: candidate,
                    error: SbxError::BwrapUntrusted(format!("无法检查 {candidate}：{err}")),
                };
            }
        }
    }
    BwrapLookup::Missing(SbxError::BwrapNotFound(format!(
        "找不到 bubblewrap（查过 {}），请安装 bubblewrap 软件包",
        BWRAP_CANDIDATES.join("、")
    )))
}

/// bwrap 是不是 setuid 安装（`mode` 是 `BwrapLookup::Trusted` 里的 st_mode）。
pub fn is_setuid(mode: u32) -> bool {
    mode & libc::S_ISUID != 0
}

/// `run` 用：只有可信的 bwrap 才返回路径和「是不是 setuid 安装」，其余情况都是错误。
fn locate_bwrap() -> Result<(&'static str, bool), SbxError> {
    match lookup_bwrap() {
        BwrapLookup::Trusted { path, mode } => Ok((path, is_setuid(mode))),
        BwrapLookup::Untrusted { error, .. } | BwrapLookup::Missing(error) => Err(error),
    }
}

/// Linux 上 current_exe 读的是 /proc/self/exe。可执行文件被删除或替换后，
/// 内核会在路径末尾加上这个后缀，这时沙箱里绑定不到它。
const DELETED_SUFFIX: &[u8] = b" (deleted)";

/// 启动器自身的绝对路径（已解析符号链接），内层在沙箱里要重新执行它。
/// `probe` 的自检也用它来执行自己的 `run`。
pub fn self_path() -> Result<PathBuf, SbxError> {
    let path = std::env::current_exe()
        .map_err(|e| SbxError::SelfPathFailed(format!("无法取得启动器自身路径：{e}")))?;
    if path.as_os_str().as_bytes().ends_with(DELETED_SUFFIX) {
        return Err(SbxError::SelfPathFailed(format!(
            "启动器文件已被删除或替换：{}",
            path.display()
        )));
    }
    strict_absolute(&path)
        .map_err(|reason| SbxError::SelfPathFailed(format!("启动器自身路径{reason}")))
}

/// `run` 子命令：成功时 execve 不返回，所以返回类型里只有错误。
pub fn run_outer(raw: Vec<OsString>) -> Result<Infallible, SbxError> {
    let args = parse_run(raw)?;
    // 闭包不能换成直接传 std::env::var_os：它的参数是泛型 AsRef<OsStr>，
    // 推不出 resolve 要的「对任意生命周期的 &OsStr」。
    let env = env_pass::resolve(&args.env_pass, |name| std::env::var_os(name))?;
    // 只看调用方给的那个目录，和这台机器有没有 bwrap 无关，所以排在找 bwrap 之前。
    if let Some(dir) = &args.shm_dir {
        shm_dir::check(dir)?;
    }
    // 同理排在找 bwrap 之前：要遮的目录不存在或有一级是符号链接时不执行（见 mask.rs）。
    for dir in &args.mask {
        mask::check(dir)?;
    }
    let self_path = self_path()?;
    let (bwrap, setuid) = locate_bwrap()?;
    // 要先问一次版本：下面是直接变成 bwrap，没有「选项不认就换一组再试」的机会。
    let features = bwrap_features::detect(bwrap, setuid)?;
    let argv = build_bwrap_argv(&args, &self_path, features);
    let plan = ExecPlan::with_argv_env(Path::new(bwrap), &argv, &env)?;
    signals::reset()?;
    // 不设 no_new_privs、不关描述符：这些由内层在沙箱里做。在这里设 no_new_privs
    // 会让 setuid 安装的 bwrap（部分发行版如此）失去特权而无法建沙箱。
    let err = execv_raw(&plan);
    Err(SbxError::BwrapExecFailed(format!(
        "执行 {bwrap} 失败：{err}"
    )))
}

#[cfg(test)]
#[path = "outer_tests.rs"]
mod tests;
