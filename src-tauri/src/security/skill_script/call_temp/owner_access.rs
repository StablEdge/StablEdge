//! 把一棵目录树里每个目录的属主权限（读、写、进入）加回去，好让随后的删除走得下去：脚本可以
//! 把自己建的子目录改成属主也进不去、写不了。
//!
//! **删目录时脚本可能还在跑。** 调用被取消或超时时，宿主结束的只是外层 bwrap，沙箱里的进程要
//! 稍后才被带走；这段时间它还能改这棵树，比如把某个子目录换成指向树外的符号链接，想让宿主去
//! 改树外目录的权限。所以这里不把任何路径字符串交给会跟链接的调用：
//!
//! - 从调用目录起，每个目录都拿一个把手（`O_PATH` 描述符）。子目录只经「上一级的把手 + 名字」
//!   打开，带 `O_NOFOLLOW`、`O_DIRECTORY`：名字被换成链接就打不开，跳过；上一级被挪走、原处换成
//!   别的东西也无妨，把手指的还是原来那个目录。
//! - 权限改在把手指的那个目录上，列子项也从把手列。两样都经 `/proc/self/fd/<n>`：内核按描述符
//!   直接找到目录，不重新走路径。
//!
//! 因此改到的只会是「打开那一刻确实是这棵树里某个目录的直接子目录」的目录。脚本能挪进树里的
//! 只有它本来就写得了的目录（对话的工作区里的），给那些目录加属主权限它自己也做得到。
//!
//! 只在 Linux 上有：私有的调用目录只有 Linux 的正式路径在用（见 `call_temp.rs`）。

use std::ffi::OsStr;
use std::fs::{File, OpenOptions, Permissions, ReadDir};
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use super::private_dir::PRIVATE_DIR_MODE;

/// 拿目录的把手：不跟链接，不是目录就失败。`O_PATH` 让属主进不去、读不了的目录也打得开。
const DIR_HANDLE_FLAGS: i32 = libc::O_PATH | libc::O_NOFOLLOW | libc::O_DIRECTORY;
/// 每个描述符在这里有一个指向它所指文件的入口。
const FD_DIR: &str = "/proc/self/fd";
/// 同时最多开着这么多层。每层两个描述符（把手、列子项），层数由脚本决定，不能让它耗尽宿主的
/// 描述符。更深的不往下走，留给随后的删除去报错，残留由以后的清理再试。
const MAX_OPEN_LEVELS: usize = 64;

/// 把 `root` 这棵树里每个目录的属主权限加回去。做不到的部分直接略过，不报错：成不成由随后的
/// 删除说了算。
pub(super) fn restore_owner_access(root: &Path) {
    restore_with(root, &mut |_| {});
}

/// `before_open`：列出一个子目录的名字之后、打开它之前调用。正式路径什么也不做；测试用它在这个
/// 空档里把目录换掉。
fn restore_with(root: &Path, before_open: &mut dyn FnMut(&OsStr)) {
    // 调用目录自己也不跟链接。它的上级（基目录）不在沙箱里，脚本换不了。
    let Ok(root) = open_dir_handle(root) else {
        return;
    };
    // 用显式的栈而不是递归：目录层数由脚本决定，不能让它决定宿主的栈深。
    let mut open_levels = vec![Level::enter(root)];
    while let Some(level) = open_levels.last_mut() {
        match level.next_subdir(before_open) {
            Some(child) if open_levels.len() < MAX_OPEN_LEVELS => {
                open_levels.push(Level::enter(child));
            }
            Some(_too_deep) => {}
            None => {
                open_levels.pop();
            }
        }
    }
}

/// 正在处理的一层目录。
struct Level {
    dir: File,
    /// `None`：权限加不回去或列不出来，这一层到此为止。
    entries: Option<ReadDir>,
}

impl Level {
    fn enter(dir: File) -> Self {
        let entries = grant_owner_access(&dir)
            .and_then(|()| std::fs::read_dir(fd_path(&dir)))
            .ok();
        Self { dir, entries }
    }

    /// 下一个打得开的子目录的把手；这一层走完了返回 `None`。
    fn next_subdir(&mut self, before_open: &mut dyn FnMut(&OsStr)) -> Option<File> {
        let entries = self.entries.as_mut()?;
        for entry in entries.by_ref().flatten() {
            // `file_type` 不跟链接：指向目录的链接在这里不算目录。
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            let name = entry.file_name();
            before_open(&name);
            if let Ok(child) = open_dir_handle(&fd_path(&self.dir).join(name)) {
                return Some(child);
            }
        }
        None
    }
}

fn open_dir_handle(path: &Path) -> io::Result<File> {
    // 带 `O_PATH` 时读写方式不起作用，`read(true)` 只是 `OpenOptions` 要求给一个。
    OpenOptions::new()
        .read(true)
        .custom_flags(DIR_HANDLE_FLAGS)
        .open(path)
}

fn fd_path(handle: &File) -> PathBuf {
    Path::new(FD_DIR).join(handle.as_raw_fd().to_string())
}

fn grant_owner_access(dir: &File) -> io::Result<()> {
    let mode = dir.metadata()?.permissions().mode() | PRIVATE_DIR_MODE;
    std::fs::set_permissions(fd_path(dir), Permissions::from_mode(mode))
}

#[cfg(test)]
#[path = "owner_access_tests.rs"]
mod tests;
