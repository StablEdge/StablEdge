//! 第 3、4 步：核对管理员目录、清上次的残留，把调用方的文件拿进管理员目录。
//!
//! 拿进来以后的每一步都只用这份拷贝，不再碰调用方的路径：验签通过之后调用方再把原文件换掉，
//! 装上的仍是验过的那一份。
//!
//! 调用方的文件只打开一次，所有核对都在打开后的描述符上做，不再按路径查：按路径查的话，
//! 查完到用之间路径可以被换成别的东西。
//!
//! 打开的那一下按发起人的身份判权限，不用管理员的（[`open_callers_file`]）。路径是调用方给的，
//! 中间的目录是符号链接时照样会跟过去：用管理员身份开，等于让调用方指挥管理员去打开任意一个
//! 路径（有的设备文件光是被打开就有副作用）；按发起人的身份开，打得开的都是他自己本来就打得开的。

use std::fs::{DirBuilder, File, OpenOptions};
use std::io::{ErrorKind, Read};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use crate::constants::{
    DIR_FORBIDDEN_MODE_BITS, DIR_MODE, DISK_MARGIN_BYTES, FILE_MODE, STAGED_NAME,
};
use crate::identity::Caller;
use crate::report::{Failure, Outcome};
use crate::sys::{make_private_dir, Layout, System};

fn state(reason: &'static str) -> Failure {
    Failure::new(Outcome::BadSystemState, reason)
}

fn request(reason: &'static str) -> Failure {
    Failure::new(Outcome::BadRequest, reason)
}

/// 第 3 步：两级管理员目录不存在就建，已存在就核对；然后清掉上次留下的临时目录。
pub fn prepare_admin_dirs(layout: &Layout) -> Result<(), Failure> {
    ensure_admin_dir(&layout.admin_cache_dir, layout.admin_uid)?;
    ensure_admin_dir(&layout.admin_update_dir, layout.admin_uid)?;
    clear_leftovers(&layout.admin_update_dir)
}

/// 不存在就建（700）。不管是不是刚建的都核对一遍：是真目录（不是符号链接）、归管理员、
/// 同组和其他人不可写。不合规就拒绝，不去改它：改权限等于替抢先建目录的人收拾。
fn ensure_admin_dir(path: &Path, owner: u32) -> Result<(), Failure> {
    match DirBuilder::new().mode(DIR_MODE).create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
        Err(_) => return Err(state("建不了管理员目录")),
    }
    let meta = std::fs::symlink_metadata(path).map_err(|_| state("查不了管理员目录"))?;
    let compliant = meta.file_type().is_dir()
        && meta.uid() == owner
        && meta.permissions().mode() & DIR_FORBIDDEN_MODE_BITS == 0;
    if compliant {
        Ok(())
    } else {
        Err(state("管理员目录的类型、属主或权限不对"))
    }
}

/// 删掉临时目录的上一级下面的所有东西（上次被强行结束时会留下）。拿着自己那把锁才会走到
/// 这里，所以不会删到另一个正在跑的小程序的目录。不跟符号链接。
fn clear_leftovers(dir: &Path) -> Result<(), Failure> {
    let failed = || state("清不掉上次留下的临时目录");
    for entry in std::fs::read_dir(dir).map_err(|_| failed())? {
        let entry = entry.map_err(|_| failed())?;
        let is_dir = entry.file_type().map_err(|_| failed())?.is_dir();
        let removed = if is_dir {
            std::fs::remove_dir_all(entry.path())
        } else {
            std::fs::remove_file(entry.path())
        };
        removed.map_err(|_| failed())?;
    }
    Ok(())
}

/// 管理员目录里的那份拷贝，连同装它的临时目录。这个值被丢掉时整个临时目录一起删掉，
/// 所以任何一步失败、提前返回，拷贝都不会留下。
#[derive(Debug)]
pub struct Staged {
    dir: PathBuf,
    package: PathBuf,
}

impl Staged {
    /// 临时目录。查询的输出、安装的日志也放在里面。
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// 拷贝现在的路径。
    pub fn package(&self) -> &Path {
        &self.package
    }

    /// 在临时目录里给拷贝改名（apt、dnf 靠扩展名认本地文件）。
    pub fn rename_package(&mut self, name: &str) -> std::io::Result<()> {
        let renamed = self.dir.join(name);
        std::fs::rename(&self.package, &renamed)?;
        self.package = renamed;
        Ok(())
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// 第 4 步第 1、2 小步：打开调用方的文件并在描述符上核对，返回文件和它的大小。
///
/// 只读、不跟符号链接（最后一段是符号链接就打不开）、不阻塞（管道、设备文件不会让小程序
/// 卡住；对普通文件没有影响）、不让它成为控制终端。
///
/// 打开的那一下先把文件访问的身份换成发起人，开完（不管开没开成）马上换回管理员；两次有一次
/// 没换成就不往下走。中间只有打开这一个动作，没有提前返回的路。这样做以后：
///
/// - 发起人自己打不开的路径，小程序也打不开（按 10 报「打不开安装包」）；
/// - 家目录在「把 root 当成匿名用户」的网络盘（NFS 的 root_squash）上时，按道理能打开了（没有
///   实测）；
/// - 组没有换（静态链接后查不了发起人属于哪些组），所以靠「同组可进」才进得去的目录按管理员的组算：
///   发起人靠自己的组进得去的目录这里进不去，只让 root 组进的目录这里进得去。宿主把包下到发起人
///   自己的目录里，用不到组；进得去以后照样只收发起人自己的普通文件；
/// - 挂载时没允许别的用户访问的 FUSE 目录（有的加密家目录是这样）仍然打不开：它认的是进程的
///   整套身份，不是文件访问的这一项。
pub fn open_callers_file(
    system: &dyn System,
    layout: &Layout,
    path: &Path,
    caller: Caller,
    max_bytes: u64,
) -> Result<(File, u64), Failure> {
    if !system.set_file_identity(caller.uid) {
        return Err(state("换不成发起人的身份去打开安装包"));
    }
    let opened = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY)
        .open(path);
    if !system.set_file_identity(layout.admin_uid) {
        return Err(state("打开安装包以后换不回管理员的身份"));
    }
    let file = opened.map_err(|_| request("打不开安装包"))?;
    let meta = file.metadata().map_err(|_| request("查不了安装包"))?;
    if !meta.file_type().is_file() {
        return Err(request("安装包不是普通文件"));
    }
    if meta.uid() != caller.uid {
        return Err(request("安装包不归发起人所有"));
    }
    let size = meta.len();
    if size == 0 {
        return Err(request("安装包是空的"));
    }
    if size > max_bytes {
        return Err(request("安装包太大"));
    }
    Ok((file, size))
}

/// 第 4 步第 3、4 小步：查管理员目录所在的盘放得下，建临时目录，把内容拷进去。
/// 只拷 `size` 个字节（核对时看到的大小），多出来的不读；少了算调用方的文件有问题。
pub fn copy_into_admin_dir(
    system: &dyn System,
    layout: &Layout,
    source: File,
    size: u64,
) -> Result<Staged, Failure> {
    let free = system
        .free_bytes(&layout.admin_update_dir)
        .ok_or_else(|| state("查不出管理员目录所在的盘还剩多少空间"))?;
    if free < size.saturating_add(DISK_MARGIN_BYTES) {
        return Err(Failure::new(
            Outcome::NoSpace,
            "管理员目录所在的盘放不下安装包",
        ));
    }
    let dir = make_private_dir(&layout.admin_update_dir).ok_or_else(|| state("建不了临时目录"))?;
    let package = dir.join(STAGED_NAME);
    // 先交给 Staged 管，下面任何一步失败临时目录都会被删掉。
    let staged = Staged { dir, package };
    let mut target = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(FILE_MODE)
        .open(staged.package())
        .map_err(|_| state("建不了安装包的拷贝"))?;
    let copied =
        std::io::copy(&mut source.take(size), &mut target).map_err(|error| copy_failure(&error))?;
    if copied != size {
        return Err(request("安装包在拷贝过程中变短了"));
    }
    target.sync_all().map_err(|error| copy_failure(&error))?;
    Ok(staged)
}

fn copy_failure(error: &std::io::Error) -> Failure {
    if error.raw_os_error() == Some(libc::ENOSPC) {
        Failure::new(Outcome::NoSpace, "拷贝安装包时磁盘满了")
    } else {
        state("拷贝安装包时出错")
    }
}

#[cfg(test)]
#[path = "staging_copy_tests.rs"]
mod copy_tests;
#[cfg(test)]
#[path = "staging_tests.rs"]
mod tests;
