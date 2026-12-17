//! 只能从还开着的内嵌标签读写登录态的平台（Linux：内嵌标签是 WebKitGTK，身份 Profile 目录读写不了）
//! 上多出来的两条规则。从 `source.rs` 拆出来放这里（那个文件在行数基线里，不再加长）：
//!
//! - [`for_platform`]：选来源时就把选出的 Profile 换成不可用，给模型 `LOGIN_SOURCE_TAB_REQUIRED`，
//!   而不是等读取失败再出笼统的「读取失败」；
//! - [`once_per_thread`]：这句提示每个对话只带一次。不用内嵌标签的用户每次 open / navigate 都会走到
//!   这里，句句都带会塞满模型上下文。之后只要有一次读取没出提示（也就是从标签读到了），就重新计，
//!   标签再没了时再提一次。
//!
//! 状态只在内存里、按 thread 记，只存 thread id，不存 Cookie；进程重启后重新计。回写不经过这里。

use super::notes;
use super::source::CookieSource;
use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

#[cfg(test)]
#[path = "tab_only_tests.rs"]
mod tests;

/// 这个平台上只能从还开着的内嵌标签读写 Cookie。
const TAB_ONLY_PLATFORM: bool = cfg!(target_os = "linux");

/// 已经带过这句提示的 thread。
static NOTED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// 选出的 Profile 换成「不可用」并带专门的码；标签和本来就不可用的原样返回。
pub fn require_live_tab(source: CookieSource) -> CookieSource {
    match source {
        CookieSource::Profile { .. } => CookieSource::Unavailable {
            code: notes::CODE_TAB_REQUIRED,
            note: notes::NOTE_TAB_REQUIRED,
        },
        other => other,
    }
}

/// [`super::source::resolve`] 用：只在只认标签的平台上套 [`require_live_tab`]。
pub fn for_platform(source: CookieSource) -> CookieSource {
    if TAB_ONLY_PLATFORM {
        require_live_tab(source)
    } else {
        source
    }
}

fn is_tab_required(note: &str) -> bool {
    note == notes::tagged(notes::CODE_TAB_REQUIRED, notes::NOTE_TAB_REQUIRED)
}

/// 一次读取之后要不要把提示带给模型：`LOGIN_SOURCE_TAB_REQUIRED` 每个 thread 只带第一次；
/// 没有提示（读取正常）时把这个 thread 重新计；别的提示原样带。锁坏了就原样带，不吞提示。
pub fn once_per_thread(thread_id: &str, note: Option<String>) -> Option<String> {
    let Ok(mut noted) = NOTED.lock() else {
        return note;
    };
    match note {
        None => {
            noted.remove(thread_id);
            None
        }
        Some(text) if is_tab_required(&text) => noted.insert(thread_id.to_string()).then_some(text),
        other => other,
    }
}
