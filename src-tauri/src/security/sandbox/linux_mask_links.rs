//! 一个目录的写法一路经过哪些符号链接（`linux_mask.rs` 用它判断脚本换不换得掉其中哪一个）。
//!
//! 一级一级走：每到一级先看它自己是不是链接，是就读出链接里写的文字，接着走那段文字。不拿「解析到底
//! 的路径」一步跳过去：链接指到的那条路中途还可以再经过别的链接，哪一个落在交进沙箱的路径下面，
//! 脚本都能把它删掉、在原位建一个真目录。
//!
//! 只管走，不碰系统（`link_at` 由调用方给，正式代码用 `linux_protected::link_at_on_disk`）。

use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

const FILESYSTEM_ROOT: &str = "/";
const PARENT_DIR: &str = "..";
/// 一条路最多跟几个链接，和内核的上限一样。超过当查不了。
pub(super) const MAX_LINK_HOPS: usize = 40;

/// 一个路径上是什么，不跟它最后一级的链接。给进来的路径，上级各级都已经是真实路径。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum LinkAt {
    /// 是符号链接，里面写着这段文字。
    Link(PathBuf),
    /// 在，不是链接。
    NotLink,
    /// 不在。
    Missing,
    /// 查不了：没权限、上级不是目录。
    Unreadable,
}

/// 把 `path` 的各级接到还没走的那一串后面（下一级放在末尾）。`.` 和开头的 `/` 不占位。
fn queue_levels(ahead: &mut Vec<OsString>, path: &Path) {
    for part in path.components().rev() {
        match part {
            Component::Normal(name) => ahead.push(name.to_os_string()),
            Component::ParentDir => ahead.push(OsString::from(PARENT_DIR)),
            Component::RootDir | Component::CurDir | Component::Prefix(_) => {}
        }
    }
}

/// `dir` 的写法一路经过的符号链接里（连同链接指到的路径中途再经过的），有没有哪个自己落在交进沙箱的
/// 路径下面。`handed_in` 收到的是链接自己所在的真实位置。查不了、链接成环返回 `None`。
pub(super) fn crosses_link(
    dir: &Path,
    handed_in: impl Fn(&Path) -> bool,
    link_at: impl Fn(&Path) -> LinkAt,
) -> Option<bool> {
    let mut ahead: Vec<OsString> = Vec::new();
    queue_levels(&mut ahead, dir);
    // 走到的地方，始终是真实路径。
    let mut real = PathBuf::from(FILESYSTEM_ROOT);
    let mut hops = 0;
    while let Some(name) = ahead.pop() {
        if name == PARENT_DIR {
            // 只有链接里的文字会带它。在 `/` 上退不动，和系统一样。
            real.pop();
            continue;
        }
        let here = real.join(&name);
        match link_at(&here) {
            LinkAt::NotLink => real = here,
            LinkAt::Link(text) => {
                if handed_in(&here) {
                    return Some(true);
                }
                hops += 1;
                if hops > MAX_LINK_HOPS {
                    return None;
                }
                if text.is_absolute() {
                    real = PathBuf::from(FILESYSTEM_ROOT);
                }
                queue_levels(&mut ahead, &text);
            }
            // 再往下都不存在，不会有链接。
            LinkAt::Missing => return Some(false),
            LinkAt::Unreadable => return None,
        }
    }
    Some(false)
}

#[cfg(test)]
#[path = "linux_mask_links_tests.rs"]
mod tests;
