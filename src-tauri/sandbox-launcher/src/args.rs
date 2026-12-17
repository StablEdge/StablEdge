//! `inner` 子命令的参数解析（纯函数，不碰系统），`run` 子命令也复用这里的解析。
//!
//! 调用方是宿主拼好的参数，不是人手敲的，所以这里一律从严：
//! 不认识的选项、缺值、缺 `--`、相对路径都直接报错，不做任何猜测或纠正。
//! 不认识的选项单独报 `SBX_ARG_UNKNOWN`，说明里只有选项名，见 [`looks_like_option_name`]。
//! `run` 在此基础上多认 `--cwd`、`--env-pass`、`--shm-dir` 和 `--mask`，路径的额外校验在
//! `run_args.rs`。
//!
//! 同一路径既给 `--ro` 又给 `--rw`（或 `--rx`）时取并集：Landlock 对同一处的
//! 多条规则本来就是叠加放行，外层 bwrap 也按可写绑定。唯一的例外见
//! `check_rw_rx_disjoint`。

use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

use crate::error::SbxError;

/// 网络策略。必须显式给出，没有默认值：老调用方不会因为默认值变化而悄悄放开网络。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetPolicy {
    /// `--net deny`：沙箱在自己的网络命名空间里，只有回环接口，连不到宿主和外面。
    Deny,
    /// `--net host`（契约第 2 代起）：不隔离网络。沙箱和宿主共用网络命名空间，目标程序能连
    /// 宿主回环上的端口、内网和公网；连出去启动器不做任何筛选。连进来的不给：listen 整个拒掉
    /// （Unix socket 的也在内），TCP 也不能 bind（内核有 Landlock 第 4 代时），原因见
    /// seccomp_rules_listen.rs 的 `HOST_NET_EPERM`。文件、进程、权限这几层照旧（三层各自放开了什么见
    /// bwrap_cmd.rs、seccomp_rules.rs、landlock_rules.rs 里对应的分支）。
    Host,
}

impl NetPolicy {
    /// `--net` 的取值。按字节精确匹配，大小写、空白都不放宽；不认识的值返回 `None`。
    /// 取值只增不改：宿主和启动器可能不是同一版（见宿主那边 NOTES.md 的「启动器契约代数」）。
    pub fn from_value(value: &OsStr) -> Option<Self> {
        match value.to_str()? {
            "deny" => Some(NetPolicy::Deny),
            "host" => Some(NetPolicy::Host),
            _ => None,
        }
    }

    /// 命令行上的写法，外层传给内层时用。和 `from_value` 认的写法一一对应
    /// （args_net_tests.rs 钉着）。
    pub fn as_value(self) -> &'static str {
        match self {
            NetPolicy::Deny => "deny",
            NetPolicy::Host => "host",
        }
    }
}

/// 解析后的 `inner` 参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InnerArgs {
    /// `--ro`：只读（读文件、列目录）。
    pub ro: Vec<PathBuf>,
    /// `--rx`：只读并且可执行。
    pub rx: Vec<PathBuf>,
    /// `--rw`：可读可写，不可执行。
    pub rw: Vec<PathBuf>,
    pub net: NetPolicy,
    /// `--rlimit-as`，字节。
    pub rlimit_as: Option<u64>,
    /// `--rlimit-data`，字节。
    pub rlimit_data: Option<u64>,
    /// `--rlimit-cpu`，秒（软上限；硬上限再加 1 秒）。
    pub rlimit_cpu: Option<u64>,
    /// `--rlimit-nproc`，进程（线程）数，计数范围见 rlimit.rs。
    pub rlimit_nproc: Option<u64>,
    /// 目标程序的绝对路径。
    pub program: PathBuf,
    /// 目标程序的参数（不含 argv[0]）。
    pub program_args: Vec<OsString>,
}

/// 解析方言：`run` 比 `inner` 多认 `--cwd`、`--env-pass`、`--shm-dir` 和 `--mask`，其余选项和
/// 校验完全相同。两边共用一份解析代码，免得规则慢慢走样。内层不认 `--env-pass`：环境由外层
/// 在执行 bwrap 时定好，内层只是原样传给目标程序。内层也不认 `--shm-dir`：目录由外层绑到
/// `/dev/shm`，内层收到的是一条普通的 `--rw /dev/shm`。内层同样不认 `--mask`：遮住是外层
/// 用挂载做的，内层什么都不用知道。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    Inner,
    Run,
}

/// `parse_common` 的结果。`cwd`、`shm_dir`、`mask` 和 `env_pass` 只有 `Dialect::Run` 下才可能有值。
pub struct Parsed {
    pub inner: InnerArgs,
    pub cwd: Option<PathBuf>,
    /// `--shm-dir`：宿主上的一个目录，绑到沙箱里的 `/dev/shm`。
    pub shm_dir: Option<PathBuf>,
    /// `--mask`（契约第 2 代起）：要遮住的目录，按命令行顺序，可以给多个；校验在 mask.rs。
    pub mask: Vec<PathBuf>,
    /// `--env-pass` 点名的变量名，按命令行顺序；名字的校验在 env_pass.rs。
    pub env_pass: Vec<OsString>,
}

fn invalid(msg: impl Into<String>) -> SbxError {
    SbxError::ArgsInvalid(msg.into())
}

/// 写法像选项名：`--` 后面至少一个字符，只有小写字母、数字、连字符（本程序的选项都是这个写法）。
///
/// 不认识的参数里，只有这种写法的报 `SBX_ARG_UNKNOWN`，说明就是这个名字；宿主按同样的写法校验后记进
/// 日志。其余的（`--ro=/etc`、`-r`、没有 `--` 就出现的路径……）仍报 `SBX_ARGS_INVALID`：它们可能带着
/// 路径，不能当成名字交出去。
fn looks_like_option_name(arg: &str) -> bool {
    let Some(name) = arg.strip_prefix("--") else {
        return false;
    };
    let allowed = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-';
    !name.is_empty() && name.bytes().all(allowed)
}

/// 取选项的值；值缺失时报错。
fn take_value(iter: &mut std::vec::IntoIter<OsString>, option: &str) -> Result<OsString, SbxError> {
    iter.next()
        .ok_or_else(|| invalid(format!("选项 {option} 缺少值")))
}

/// 校验并转换绝对路径。空串和相对路径都拒绝：相对路径的含义取决于启动器的
/// 工作目录，而外层沙箱里的工作目录和宿主看到的不一定一致。
fn absolute_path(value: OsString, what: &str) -> Result<PathBuf, SbxError> {
    let path = PathBuf::from(value);
    if !path.is_absolute() {
        return Err(invalid(format!("{what}必须是绝对路径：{}", path.display())));
    }
    Ok(path)
}

/// 取路径类选项的值并校验。
fn path_value(iter: &mut std::vec::IntoIter<OsString>, option: &str) -> Result<PathBuf, SbxError> {
    let value = take_value(iter, option)?;
    absolute_path(value, &format!("选项 {option} 的路径"))
}

/// 解析十进制正整数。不用 `str::parse` 的宽松写法（它接受前导 `+`），
/// 只认纯数字，避免同一个值有多种写法。
fn positive_number(value: &OsStr, option: &str) -> Result<u64, SbxError> {
    let text = value
        .to_str()
        .ok_or_else(|| invalid(format!("选项 {option} 的值不是有效的 UTF-8")))?;
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return Err(invalid(format!(
            "选项 {option} 的值必须是十进制正整数：{text}"
        )));
    }
    let number: u64 = text
        .parse()
        .map_err(|_| invalid(format!("选项 {option} 的值超出范围：{text}")))?;
    if number == 0 {
        return Err(invalid(format!("选项 {option} 的值必须大于 0")));
    }
    Ok(number)
}

/// 同一个资源上限给两次时，取哪个都是猜，所以直接报错。
fn set_once(slot: &mut Option<u64>, value: u64, option: &str) -> Result<(), SbxError> {
    if slot.is_some() {
        return Err(invalid(format!("选项 {option} 只能给一次")));
    }
    *slot = Some(value);
    Ok(())
}

/// 拒绝「可写路径和可执行路径一个在另一个之下」（含两者相同），两个方向都拒。
///
/// Landlock 对同一处的规则取并集：`--rx /a --rw /a/out` 会让 /a/out 下的文件既可写
/// 又可执行，目标程序写一个可执行文件就能直接运行；`--rw /a --rx /a/bin` 同理，
/// /a/bin 下的文件也是既可写又可执行。调用方这样写多半是想把工具链目录和输出目录
/// 放在一起，并不是真想要「写了就能跑」，所以直接报错。
///
/// 这不是安全边界，只防误操作：实测（Ubuntu 24.04，内核 6.8）可写目录里的程序
/// 虽然不能直接执行（126），但 `/lib64/ld-linux-x86-64.so.2 <可写目录>/程序` 能跑，
/// Python ctypes 加载可写目录里的 so 也能跑。
fn check_rw_rx_disjoint(rx: &[PathBuf], rw: &[PathBuf]) -> Result<(), SbxError> {
    for writable in rw {
        // Path::starts_with 按分量比较：/ab 不算在 /a 下面。
        if let Some(exec_root) = rx.iter().find(|root| writable.starts_with(root)) {
            return Err(invalid(format!(
                "--rw 的路径不能是 --rx 路径或在它下面（否则写进去的文件可以执行）：{} 在 {} 下",
                writable.display(),
                exec_root.display()
            )));
        }
        if let Some(exec_path) = rx.iter().find(|path| path.starts_with(writable)) {
            return Err(invalid(format!(
                "--rx 的路径不能在 --rw 路径下面（否则它既可写又可执行）：{} 在 {} 下",
                exec_path.display(),
                writable.display()
            )));
        }
    }
    Ok(())
}

/// 解析 `inner` 之后的参数（不含程序名和子命令名本身）。
pub fn parse_inner(args: Vec<OsString>) -> Result<InnerArgs, SbxError> {
    parse_common(args, Dialect::Inner).map(|parsed| parsed.inner)
}

/// `inner` 和 `run` 共用的解析。`Dialect::Inner` 下 `--cwd` 等 `run` 才有的选项和其他未知选项一样报错。
pub fn parse_common(args: Vec<OsString>, dialect: Dialect) -> Result<Parsed, SbxError> {
    let mut ro = Vec::new();
    let mut rx = Vec::new();
    let mut rw = Vec::new();
    let mut net: Option<NetPolicy> = None;
    let mut rlimit_as = None;
    let mut rlimit_data = None;
    let mut rlimit_cpu = None;
    let mut rlimit_nproc = None;
    let mut cwd: Option<PathBuf> = None;
    let mut shm_dir: Option<PathBuf> = None;
    let mut mask: Vec<PathBuf> = Vec::new();
    let mut env_pass: Vec<OsString> = Vec::new();
    let mut saw_separator = false;

    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        let Some(option) = arg.to_str() else {
            return Err(invalid(format!(
                "无法识别的参数：{}",
                arg.to_string_lossy()
            )));
        };
        match option {
            "--" => {
                saw_separator = true;
                break;
            }
            "--ro" => ro.push(path_value(&mut iter, option)?),
            "--rx" => rx.push(path_value(&mut iter, option)?),
            "--rw" => rw.push(path_value(&mut iter, option)?),
            "--net" => {
                let value = take_value(&mut iter, option)?;
                let Some(policy) = NetPolicy::from_value(&value) else {
                    return Err(invalid(format!(
                        "选项 --net 只支持 deny 或 host：{}",
                        value.to_string_lossy()
                    )));
                };
                // 同一个值给几次都接受（第 0 代起就接受重复的 deny）。两次给的不一样时取哪个
                // 都是猜，而猜错的一边是放开网络，所以报错。
                if matches!(net, Some(earlier) if earlier != policy) {
                    return Err(invalid("选项 --net 给了不止一次，取值不一致"));
                }
                net = Some(policy);
            }
            "--rlimit-as" => {
                let value = positive_number(&take_value(&mut iter, option)?, option)?;
                set_once(&mut rlimit_as, value, option)?;
            }
            "--rlimit-data" => {
                let value = positive_number(&take_value(&mut iter, option)?, option)?;
                set_once(&mut rlimit_data, value, option)?;
            }
            "--rlimit-cpu" => {
                let value = positive_number(&take_value(&mut iter, option)?, option)?;
                // 硬上限是软上限加 1，这里先确认加得上去，免得到 setrlimit 时才溢出。
                if value.checked_add(1).is_none() {
                    return Err(invalid("选项 --rlimit-cpu 的值超出范围"));
                }
                set_once(&mut rlimit_cpu, value, option)?;
            }
            "--rlimit-nproc" => {
                let value = positive_number(&take_value(&mut iter, option)?, option)?;
                set_once(&mut rlimit_nproc, value, option)?;
            }
            "--cwd" if dialect == Dialect::Run => {
                let value = path_value(&mut iter, option)?;
                // 和 rlimit 一样：给两次时取哪个都是猜。
                if cwd.is_some() {
                    return Err(invalid("选项 --cwd 只能给一次"));
                }
                cwd = Some(value);
            }
            "--shm-dir" if dialect == Dialect::Run => {
                let value = path_value(&mut iter, option)?;
                // 沙箱里只有一个 /dev/shm，给两次时取哪个都是猜。
                if shm_dir.is_some() {
                    return Err(invalid("选项 --shm-dir 只能给一次"));
                }
                shm_dir = Some(value);
            }
            // 能不能遮、和别的路径冲不冲突在 mask::validate 里查，这里只收集。
            "--mask" if dialect == Dialect::Run => mask.push(path_value(&mut iter, option)?),
            // 名字的合法性（LD_*、GLIBC_TUNABLES、重复等）在 env_pass::resolve 里查，
            // 这里只收集。
            "--env-pass" if dialect == Dialect::Run => {
                env_pass.push(take_value(&mut iter, option)?);
            }
            other if looks_like_option_name(other) => {
                return Err(SbxError::ArgUnknown(other.to_owned()));
            }
            other => {
                return Err(invalid(format!("无法识别的参数：{other}")));
            }
        }
    }

    if !saw_separator {
        return Err(invalid("缺少 -- 和要执行的程序"));
    }
    let net = net.ok_or_else(|| invalid("缺少 --net（必须写明 deny 或 host）"))?;
    let program = iter
        .next()
        .ok_or_else(|| invalid("-- 之后缺少要执行的程序路径"))?;
    let program = absolute_path(program, "要执行的程序")?;
    let program_args: Vec<OsString> = iter.collect();
    check_rw_rx_disjoint(&rx, &rw)?;

    Ok(Parsed {
        inner: InnerArgs {
            ro,
            rx,
            rw,
            net,
            rlimit_as,
            rlimit_data,
            rlimit_cpu,
            rlimit_nproc,
            program,
            program_args,
        },
        cwd,
        shm_dir,
        mask,
        env_pass,
    })
}

#[cfg(test)]
#[path = "args_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "args_net_tests.rs"]
mod net_tests;
