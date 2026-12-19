//! `run` 子命令的参数解析（纯函数，不碰系统）。
//!
//! 选项和 `inner` 共用 `args::parse_common`，这里只做 `run` 独有的事：
//! 要求 `--cwd`，校验 `--shm-dir` 和 `--mask`，以及对路径做比 `inner` 更严的校验。
//! `run` 的路径会原样变成 bwrap 的挂载参数，挂载目标写错（比如盖住 `/proc`）后果比
//! Landlock 规则写错严重得多，所以在拼命令行之前就把可疑写法全部挡掉。

use std::ffi::OsString;
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf};

use crate::args::{parse_common, Dialect, InnerArgs};
use crate::error::SbxError;
use crate::mask;

/// 启动器自己提供的挂载点（bwrap 的 `--proc` / `--dev`）。调用方绑定它们或
/// 它们下面的路径，等于用宿主的真 /proc、/dev 盖掉沙箱里的那份。
pub const RESERVED_ROOTS: [&str; 2] = ["/proc", "/dev"];

/// 解析并校验后的 `run` 参数。`inner` 里的路径都已换成规范写法。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunArgs {
    pub inner: InnerArgs,
    /// 沙箱里的工作目录（bwrap `--chdir`）。
    pub cwd: PathBuf,
    /// `--shm-dir`：宿主上的一个目录，绑到沙箱里的 `/dev/shm`（见 shm_dir.rs）。不给就没有可写的
    /// `/dev/shm`。
    pub shm_dir: Option<PathBuf>,
    /// `--mask`：要遮住的目录（见 mask.rs）。已去掉重复，彼此不嵌套，每个都在 `inner` 的某条
    /// 路径下面。
    pub mask: Vec<PathBuf>,
    /// `--env-pass` 点名的变量名（只有名字，值在执行前从自己的环境里取，
    /// 见 env_pass.rs）。
    pub env_pass: Vec<OsString>,
}

fn invalid(msg: impl Into<String>) -> SbxError {
    SbxError::ArgsInvalid(msg.into())
}

/// 校验路径是绝对路径、只由根和普通分量组成，返回规范写法
/// （去掉重复的 `/` 和末尾的 `/`）。错误只返回说明文字，由调用方决定错误码。
///
/// 不允许 `.`、`..`：bwrap 和 Landlock 对它们的解析时机不同（bwrap 在新根里
/// 解析挂载目标，Landlock 在挂载完成后解析），同一个写法可能指向两个地方。
/// `Path::components()` 会悄悄吃掉中间的 `.`（`/a/./b` 只剩 a、b），只看它会漏掉，
/// 所以先按原始字节逐段查一遍。
pub fn strict_absolute(path: &Path) -> Result<PathBuf, String> {
    let has_dot_segment = path
        .as_os_str()
        .as_bytes()
        .split(|b| *b == b'/')
        .any(|segment| segment == &b"."[..] || segment == &b".."[..]);
    if has_dot_segment {
        return Err(format!("不能含 . 或 .. 分量：{}", path.display()));
    }
    if !path.is_absolute() {
        return Err(format!("必须是绝对路径：{}", path.display()));
    }
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::RootDir | Component::Normal(_) => normalized.push(component.as_os_str()),
            _ => {
                return Err(format!("含有不允许的路径分量：{}", path.display()));
            }
        }
    }
    Ok(normalized)
}

fn strict_path(path: &Path, what: &str) -> Result<PathBuf, SbxError> {
    strict_absolute(path).map_err(|reason| invalid(format!("{what}{reason}")))
}

/// 要绑进沙箱的宿主路径：在通用校验之上，不能是 `/`，不能落在保留挂载点里。
/// 绑定 `/` 等于把整个宿主文件系统搬进沙箱。
fn bind_path(path: &Path, option: &str) -> Result<PathBuf, SbxError> {
    let what = format!("选项 {option} 的路径");
    let path = strict_path(path, &what)?;
    if path == Path::new("/") {
        return Err(invalid(format!("{what}不能是根目录 /")));
    }
    // Path::starts_with 按分量比较，/procfoo 不算在 /proc 下面。
    if let Some(root) = RESERVED_ROOTS.iter().find(|root| path.starts_with(**root)) {
        return Err(invalid(format!(
            "{what}不能是 {root} 或它下面的路径（由启动器提供）：{}",
            path.display()
        )));
    }
    Ok(path)
}

/// `--ro` / `--rx` / `--rw` / `--mask` 的路径。
fn bind_paths(paths: Vec<PathBuf>, option: &str) -> Result<Vec<PathBuf>, SbxError> {
    paths.iter().map(|path| bind_path(path, option)).collect()
}

/// `--shm-dir` 的路径（宿主上的目录，沙箱里的 `/dev/shm`）。它在沙箱里可写，所以和 `--rw` 一样，
/// 不能和 `--rx` 的路径一个在另一个之下：Landlock 的规则跟着目录本身走，同一个目录从
/// `--rx` 那条路径进去时，写进 `/dev/shm` 的文件就既可写又可执行了（同 args.rs 的
/// `check_rw_rx_disjoint`）。目录本身的检查（存在、是空目录、在磁盘上）要碰系统，在 shm_dir.rs。
fn shm_dir_path(path: &Path, rx: &[PathBuf]) -> Result<PathBuf, SbxError> {
    let path = bind_path(path, "--shm-dir")?;
    let clash = rx
        .iter()
        .find(|exec| path.starts_with(exec) || exec.starts_with(&path));
    if let Some(exec) = clash {
        return Err(invalid(format!(
            "选项 --shm-dir 的路径和 --rx 的路径不能一个在另一个之下（否则写进 /dev/shm 的文件可以执行）：{} 和 {}",
            path.display(),
            exec.display()
        )));
    }
    Ok(path)
}

/// 解析 `run` 之后的参数（不含程序名和子命令名本身）。
pub fn parse_run(args: Vec<OsString>) -> Result<RunArgs, SbxError> {
    let parsed = parse_common(args, Dialect::Run)?;
    let cwd = parsed
        .cwd
        .ok_or_else(|| invalid("缺少 --cwd（沙箱里的工作目录必须显式给出）"))?;
    let cwd = strict_path(&cwd, "选项 --cwd 的路径")?;

    let mut inner = parsed.inner;
    inner.ro = bind_paths(inner.ro, "--ro")?;
    inner.rx = bind_paths(inner.rx, "--rx")?;
    inner.rw = bind_paths(inner.rw, "--rw")?;
    inner.program = strict_path(&inner.program, "要执行的程序")?;
    let shm_dir = parsed
        .shm_dir
        .map(|path| shm_dir_path(&path, &inner.rx))
        .transpose()?;
    // 被遮的目录也是挂载目标，写法先过同一套；再查它和上面几类路径的关系。
    let masks = mask::validate(bind_paths(parsed.mask, "--mask")?, &inner)?;
    Ok(RunArgs {
        inner,
        cwd,
        shm_dir,
        mask: masks,
        env_pass: parsed.env_pass,
    })
}

#[cfg(test)]
#[path = "run_args_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "run_args_shm_tests.rs"]
mod shm_tests;

#[cfg(test)]
#[path = "run_args_mask_tests.rs"]
mod mask_tests;

#[cfg(test)]
#[path = "run_args_contract_tests.rs"]
mod contract_tests;
