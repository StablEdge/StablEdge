//! `--mask`：把落在可见目录里面的某个目录遮住。
//!
//! # 为什么要有
//!
//! 调用方（宿主）把用户的工作区整个交给沙箱读写。工作区可以是主目录，这时应用自己的数据
//! 目录（账号、数据库、网页视图的数据、别的调用的临时目录）也落在里面。那几处不能给沙箱里
//! 的程序看，也不能让它写，更不能让它把上级目录改个名、再在原位放一份自己的。
//!
//! # 遮住是哪三样
//!
//! 实测（Ubuntu 22.04 / bubblewrap 0.6.1、Ubuntu 24.04 / 0.9.0、Fedora 44 / 0.12.0，三台
//! 结果相同）三样缺一不可：
//!
//! | 做什么 | 少了它会怎样 |
//! |---|---|
//! | 在那个目录上盖一个空的内存文件系统 | 里面的东西读得到、改得了 |
//! | 全部挂载做完以后把它改成只读 | 往里写的内容算内存，不受内存上限约束 |
//! | 它的每一级上级目录各自绑到自己身上（变成挂载点） | 上级目录能被改名：沙箱里看着还是遮住的，磁盘上那份数据却已经不在应用找它的位置了 |
//!
//! 挂载点不能改名、不能删（EBUSY）；沙箱里卸不掉挂载（没有 capability，EPERM）。
//! 命令行怎么拼、先后顺序见 bwrap_cmd.rs。
//!
//! 被遮目录里面的路径可以再用 `--ro` / `--rx` / `--rw` 单独交进来（宿主的每次调用临时目录
//! 就在应用数据目录里面）：它排在遮住之后挂载，看得见、按给的方式用，同一级的别的东西
//! 照样看不见。
//!
//! # 这里查什么
//!
//! 写法上（[`validate`]，纯函数）：
//!
//! - 必须在某条 `--ro` / `--rx` / `--rw` 路径**下面**。不在任何一条下面的目录本来就不在
//!   沙箱里，给它多半是路径算错了；和某一条相同则是自相矛盾（又要给又要遮）。
//! - 两个被遮目录不能一个在另一个下面：外面那个已经把里面的遮住了，再给里面的说不清是
//!   想要什么。同一个目录给几次按一次算。
//!
//! 目录本身（[`check`]，要碰系统）：从 `/` 到它的每一级都必须是真目录，不是符号链接。
//!
//! - 不存在：bwrap 会在真磁盘上把它建出来（实测如此），启动器不替调用方在用户的目录里
//!   建东西。
//! - 某一级是符号链接：挂载会落到链接指向的地方，字面上的那个路径没被遮住。
//!
//! 两种都不执行，报 `SBX_ARGS_INVALID`。调用方要交的是解析过符号链接的真实路径。
//!
//! 检查做不到的事，写明以免误以为有保证：
//!
//! - 检查和挂载之间有时间差。沙箱外面的程序在这期间换掉目录不在防护范围内（它本来就能直接
//!   读那些数据）；沙箱里面的程序换不了，上级目录都是挂载点。
//! - 只遮调用方点名的目录。应用的数据要是还有别的存放位置，得由调用方一并点名。
//! - 同一份数据经别的路径（另一条绑定、硬链接）还能够着时，这里拦不住。

use std::fs;
use std::path::{Path, PathBuf};

use crate::args::InnerArgs;
use crate::error::SbxError;

fn invalid(msg: String) -> SbxError {
    SbxError::ArgsInvalid(msg)
}

/// 调用方交进沙箱的全部路径（`--ro`、`--rx`、`--rw`）。
fn visible(inner: &InnerArgs) -> impl Iterator<Item = &PathBuf> {
    inner.ro.iter().chain(&inner.rx).chain(&inner.rw)
}

/// `run` 用：查 `--mask` 的写法（查什么、为什么见文件头），返回去掉重复以后的名单，顺序不变。
/// `masks` 和 `inner` 里的路径都必须已经换成规范写法（run_args.rs 的 `bind_path`）：这里按
/// 分量比较，`/a/b-x` 不算在 `/a/b` 下面。
pub fn validate(masks: Vec<PathBuf>, inner: &InnerArgs) -> Result<Vec<PathBuf>, SbxError> {
    let mut kept: Vec<PathBuf> = Vec::new();
    for mask in masks {
        let shown = mask.display();
        if visible(inner).any(|path| *path == mask) {
            return Err(invalid(format!(
                "选项 --mask 的路径不能同时用 --ro / --rx / --rw 交进沙箱：{shown}"
            )));
        }
        // 上一步已经排除了相同，这里的 starts_with 就是「在它下面」。
        if !visible(inner).any(|root| mask.starts_with(root)) {
            return Err(invalid(format!(
                "选项 --mask 的路径必须在某条 --ro / --rx / --rw 路径下面：{shown}"
            )));
        }
        if kept.contains(&mask) {
            continue;
        }
        let nested = kept
            .iter()
            .find(|other| mask.starts_with(other) || other.starts_with(&mask));
        if let Some(other) = nested {
            return Err(invalid(format!(
                "选项 --mask 的路径不能一个在另一个下面：{shown} 和 {}",
                other.display()
            )));
        }
        kept.push(mask);
    }
    Ok(kept)
}

/// `run` 用：挂载之前检查 `--mask` 给的目录（查什么、为什么见文件头）。查不了按不能用处理。
pub fn check(dir: &Path) -> Result<(), SbxError> {
    let shown = dir.display();
    // ancestors 从自己往上数到 /；倒过来从 / 往下查，报的是最上面那一级有问题的。
    let mut levels: Vec<&Path> = dir.ancestors().collect();
    levels.reverse();
    for level in levels {
        // 用 symlink_metadata：这一级是符号链接时不跟过去。
        let meta = fs::symlink_metadata(level).map_err(|err| {
            invalid(format!(
                "--mask 的目录 {shown} 检查失败（查到 {}）：{err}",
                level.display()
            ))
        })?;
        if !meta.file_type().is_dir() {
            return Err(invalid(format!(
                "--mask 的目录和它的每一级上级都必须是真目录，不能是符号链接：{}（--mask {shown}）",
                level.display()
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "mask_tests.rs"]
mod tests;
