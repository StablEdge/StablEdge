//! `run` 的 `--env-pass`：执行 bwrap 时只带调用方点名的环境变量（纯函数，不碰系统）。
//!
//! 为什么要清空环境，实测事实（Ubuntu 24.04，内核 6.8，bubblewrap 0.9.0）：
//! 1. 用 LD_PRELOAD 往已登记的启动器里注入库，AppArmor 标签不变，注入的代码能写
//!    uid_map、建挂载命名空间，即拿到带全部能力的 user namespace；注入的库还会
//!    跟着环境变量进到启动器执行的 bwrap 里，同样成功。
//! 2. 环境变量原样漏进沙箱：目标程序看得到 `DBUS_SESSION_BUS_ADDRESS`、
//!    `XDG_RUNTIME_DIR`、`SSH_CONNECTION`。
//!
//! 所以 `run` 一律用空环境执行 bwrap，只补上点名的变量。变量的值不走命令行，
//! 从启动器自己的环境里取：命令行在进程列表里别的用户也看得到。
//!
//! 哪些名字不准点名：照 glibc 给特权程序（AT_SECURE）清掉的那份名单。启动器登记了
//! AppArmor 配置、能建 user namespace，处境和特权程序相当：任何本机进程都能带着自己
//! 挑的环境来执行它。名单出处是 glibc 的 `sysdeps/generic/unsecvars.h`，取了
//! glibc-2.35、2.36、2.38、2.39、2.41、2.42 六个标签和 2026-11-20 的 master
//! （GitHub 镜像 bminor/glibc），求并集。升级支持的发行版时要重新对一遍。
//! - `LD_` 开头的按前缀整体拒绝，比名单宽，不逐个列。
//! - 其余的列在 `GLIBC_UNSECURE_NAMES`，按名字精确比对（glibc 也是精确比对）。
//! - `TMPDIR` 在 glibc 的名单里，这里故意放行，理由见 `GLIBC_UNSECURE_NAMES` 的注释。

use std::collections::BTreeSet;
use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStrExt;

use crate::error::SbxError;

/// 动态链接器读取的变量都以它开头（LD_PRELOAD、LD_LIBRARY_PATH、LD_AUDIT……），
/// 能让 bwrap 和沙箱里的程序加载任意库，一律不准点名。
pub const LOADER_VAR_PREFIX: &str = "LD_";

/// glibc 的可调参数，历史上出过提权漏洞（CVE-2023-4911），也会改变链接器行为。
pub const GLIBC_TUNABLES: &str = "GLIBC_TUNABLES";

/// glibc 给特权程序清掉的变量里不以 `LD_` 开头的那些，`TMPDIR` 除外。按字节序排列。
///
/// 其中几个能做什么：`GCONV_PATH` 让 iconv 加载任意目录下的转换模块（即任意代码）；
/// `LOCPATH`、`NLSPATH`、`TZDIR` 让 libc 去读调用方指定目录里的区域、消息、时区文件；
/// `HOSTALIASES`、`LOCALDOMAIN`、`RES_OPTIONS`、`RESOLV_HOST_CONF` 改域名解析；
/// `MALLOC_*` 改分配器行为，`MALLOC_TRACE` 还会往指定路径写文件。其余的没有逐个核对
/// 用途，照名单收。
///
/// `TMPDIR` 除外：它只决定临时文件放哪，不会让程序加载代码；而沙箱里的 Python
/// 找临时目录首先看它，宿主要靠它把临时文件指到本次调用自己的目录。沙箱里能写哪里
/// 由 bwrap 的挂载和 Landlock 管，和 `TMPDIR` 的值无关。bwrap 自己读不读 `TMPDIR`
/// 没有查证。
pub const GLIBC_UNSECURE_NAMES: [&str; 19] = [
    "GCONV_PATH",
    "GETCONF_DIR",
    GLIBC_TUNABLES,
    "HOSTALIASES",
    "LOCALDOMAIN",
    "LOCPATH",
    "MALLOC_ARENA_MAX",
    "MALLOC_ARENA_TEST",
    "MALLOC_MMAP_MAX_",
    "MALLOC_MMAP_THRESHOLD_",
    "MALLOC_PERTURB_",
    "MALLOC_TOP_PAD_",
    "MALLOC_TRACE",
    "MALLOC_TRIM_THRESHOLD_",
    "NIS_PATH",
    "NLSPATH",
    "RESOLV_HOST_CONF",
    "RES_OPTIONS",
    "TZDIR",
];

/// 名字里不能出现的字节：`=` 会让 "NAME=VALUE" 的拆分变成另一个变量，NUL 无法传给 execve。
pub const FORBIDDEN_NAME_BYTES: [u8; 2] = [b'=', 0];

fn invalid(msg: impl Into<String>) -> SbxError {
    SbxError::ArgsInvalid(msg.into())
}

/// 只校验名字本身（不看值）。
fn check_name(name: &OsStr) -> Result<(), SbxError> {
    let bytes = name.as_bytes();
    if bytes.is_empty() {
        return Err(invalid("选项 --env-pass 的变量名不能为空"));
    }
    if bytes.iter().any(|b| FORBIDDEN_NAME_BYTES.contains(b)) {
        return Err(invalid(format!(
            "选项 --env-pass 的变量名不能含 = 或 NUL：{}",
            name.to_string_lossy()
        )));
    }
    if bytes.starts_with(LOADER_VAR_PREFIX.as_bytes()) {
        return Err(invalid(format!(
            "选项 --env-pass 不能点名 {LOADER_VAR_PREFIX} 开头的变量（动态链接器会读它）：{}",
            name.to_string_lossy()
        )));
    }
    if GLIBC_UNSECURE_NAMES
        .iter()
        .any(|blocked| bytes == blocked.as_bytes())
    {
        return Err(invalid(format!(
            "选项 --env-pass 不能点名 {}（glibc 对特权程序会清掉它）",
            name.to_string_lossy()
        )));
    }
    Ok(())
}

/// 校验名字并取值，返回 (名字, 值)，顺序和命令行一致。
///
/// 先把所有名字都校验完再取值：名字不合法属于调用方写错了命令行，不应因为
/// 前面某个变量恰好没设置而报出别的原因。点名的变量没设置也报错：调用方点了名，
/// 说明目标程序需要它，悄悄不传只会让错误在沙箱里以更难查的方式出现。
/// 重复点名报错，和其他「只能给一次」的选项一致。
pub fn resolve<F>(names: &[OsString], lookup: F) -> Result<Vec<(OsString, OsString)>, SbxError>
where
    F: Fn(&OsStr) -> Option<OsString>,
{
    let mut seen = BTreeSet::new();
    for name in names {
        check_name(name)?;
        if !seen.insert(name.as_os_str()) {
            return Err(invalid(format!(
                "选项 --env-pass 重复点名了 {}",
                name.to_string_lossy()
            )));
        }
    }
    let mut pairs = Vec::with_capacity(names.len());
    for name in names {
        let value = lookup(name).ok_or_else(|| {
            invalid(format!(
                "选项 --env-pass 点名的变量没有设置：{}",
                name.to_string_lossy()
            ))
        })?;
        pairs.push((name.clone(), value));
    }
    Ok(pairs)
}

#[cfg(test)]
#[path = "env_pass_tests.rs"]
mod tests;
