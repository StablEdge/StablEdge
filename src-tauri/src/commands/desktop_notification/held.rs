//! Linux 留在通知列表里的通知记录：只存 id 的先进先出表，满了把最早的一条让出来。
//!
//! 纯数据逻辑，不碰总线，所以各平台都编、单测在 `tests.rs` 里各平台都跑；只有 `linux` 真用它。

use std::collections::VecDeque;

/// Linux 上同时留在通知列表里、还记着归属的通知上限。GNOME 横幅收起后通知还留在列表里、不算关掉；
/// 到上限时把最早的一条关掉让位，列表里留最新的这些。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) const HELD_MAX: usize = 32;

/// 记下一条新留着的通知；满了把最早的一条挪出来，交给调用方关掉。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn admit_held(held: &mut VecDeque<u32>, id: u32, cap: usize) -> Option<u32> {
    let evicted = if held.len() >= cap {
        held.pop_front()
    } else {
        None
    };
    held.push_back(id);
    evicted
}

/// 通知被点掉、关掉或让位后放掉它的记录。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn release_held(held: &mut VecDeque<u32>, id: u32) {
    held.retain(|seen| *seen != id);
}
