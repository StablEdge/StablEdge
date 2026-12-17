//! Linux 系统通知（纯终端宿主）：D-Bus 会话总线上的 `org.freedesktop.Notifications`。
//!
//! - `Notify`：`app_name` 是终端版应用名，hint `desktop-entry=stabledge-terminal`；待处理的 urgency 2
//!   （critical）、不自动收起（`expire_timeout = 0`），纯信息 urgency 1、过期时间由通知服务定（-1）；
//! - 同一 tag 再发时带上次的 id（`replaces_id`），通知服务原地替换；
//! - 静默替换（`quiet`）时 urgency 0（low）并带 `suppress-sound`，只静音（`silent`）时只带
//!   `suppress-sound`。有的通知服务替换时仍会再弹一次横幅，只能尽力；
//! - `CloseNotification`：按 tag 记下的 id 撤回。
//!
//! 只在有会话总线、且不在 SSH 下时调（`notify::os` 已按能力挡住）。会话连接缓存一条，出错时丢掉下次重连。

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use zbus::blocking::Connection;
use zbus::zvariant::Value;

use crate::notify::request::{DesktopNotifyKind, DesktopNotifyTarget, NotifyRequest};
use crate::notify::LOG_TARGET;

const DESTINATION: &str = "org.freedesktop.Notifications";
const OBJECT_PATH: &str = "/org/freedesktop/Notifications";
const INTERFACE: &str = "org.freedesktop.Notifications";
const METHOD_NOTIFY: &str = "Notify";
const METHOD_CLOSE: &str = "CloseNotification";
const HINT_DESKTOP_ENTRY: &str = "desktop-entry";
const HINT_URGENCY: &str = "urgency";
const HINT_SUPPRESS_SOUND: &str = "suppress-sound";
/// 终端版的 desktop entry 名（`stabledge-terminal.desktop`）。
const DESKTOP_ENTRY: &str = "stabledge-terminal";
/// 规范里的 urgency：0 low、1 normal、2 critical。
const URGENCY_LOW: u8 = 0;
const URGENCY_NORMAL: u8 = 1;
const URGENCY_CRITICAL: u8 = 2;
/// `expire_timeout`：0 不自动收起，-1 由通知服务定。
const EXPIRE_NEVER: i32 = 0;
const EXPIRE_DEFAULT: i32 = -1;
/// `replaces_id` 为 0 表示新开一条。
const NEW_NOTIFICATION: u32 = 0;
/// 不带图标（由 desktop entry 提供）。
const NO_ICON: &str = "";
/// 记住 tag → id 的条数（超出丢最早的）。
const TRACKED_IDS_MAX: usize = 256;

static CONNECTION: Mutex<Option<Connection>> = Mutex::new(None);
static IDS: Mutex<VecDeque<(String, u32)>> = Mutex::new(VecDeque::new());

/// 会话总线连接（缓存）；连不上返回 `None`。
fn connection() -> Option<Connection> {
    let mut slot = CONNECTION.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_none() {
        match Connection::session() {
            Ok(connection) => *slot = Some(connection),
            Err(error) => {
                tracing::warn!(target: LOG_TARGET, %error, "session bus unavailable");
                return None;
            }
        }
    }
    slot.clone()
}

fn forget_connection() {
    *CONNECTION.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

fn id_of(tag: &str) -> Option<u32> {
    let ids = IDS.lock().unwrap_or_else(|e| e.into_inner());
    ids.iter().find(|(seen, _)| seen == tag).map(|(_, id)| *id)
}

fn remember(tag: &str, id: u32) {
    let mut ids = IDS.lock().unwrap_or_else(|e| e.into_inner());
    ids.retain(|(seen, _)| seen != tag);
    if ids.len() >= TRACKED_IDS_MAX {
        ids.pop_front();
    }
    ids.push_back((tag.to_owned(), id));
}

fn take(tag: &str) -> Option<u32> {
    let mut ids = IDS.lock().unwrap_or_else(|e| e.into_inner());
    let index = ids.iter().position(|(seen, _)| seen == tag)?;
    ids.remove(index).map(|(_, id)| id)
}

/// 按分类取 urgency 与过期时间。
fn urgency_and_timeout(kind: DesktopNotifyKind) -> (u8, i32) {
    match kind {
        DesktopNotifyKind::ActionRequired => (URGENCY_CRITICAL, EXPIRE_NEVER),
        DesktopNotifyKind::Info => (URGENCY_NORMAL, EXPIRE_DEFAULT),
    }
}

/// 没有要预先准备的（desktop entry 由安装包放）。
pub(super) fn prepare() {}

pub(super) fn show(request: &NotifyRequest) -> bool {
    let Some(connection) = connection() else {
        return false;
    };
    let tag = request.effective_tag();
    let replaces = tag.and_then(id_of).unwrap_or(NEW_NOTIFICATION);
    let (urgency, timeout) = urgency_and_timeout(request.kind);
    let urgency = if request.quiet { URGENCY_LOW } else { urgency };
    let mut hints = HashMap::from([
        (HINT_DESKTOP_ENTRY, Value::from(DESKTOP_ENTRY)),
        (HINT_URGENCY, Value::from(urgency)),
    ]);
    if request.silent {
        hints.insert(HINT_SUPPRESS_SOUND, Value::from(true));
    }
    let app_name = crate::notify::text::app_title();
    let actions: Vec<&str> = Vec::new();
    let body = (
        app_name.as_str(),
        replaces,
        NO_ICON,
        request.title.as_str(),
        request.body.as_str(),
        actions,
        hints,
        timeout,
    );
    let reply = connection
        .call_method(
            Some(DESTINATION),
            OBJECT_PATH,
            Some(INTERFACE),
            METHOD_NOTIFY,
            &body,
        )
        .and_then(|message| message.body().deserialize::<u32>());
    match reply {
        Ok(id) => {
            if let Some(tag) = tag {
                remember(tag, id);
            }
            true
        }
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, %error, "desktop notification failed");
            forget_connection();
            false
        }
    }
}

pub(super) fn retract(tag: &str, _target: Option<&DesktopNotifyTarget>) -> bool {
    let Some(id) = take(tag) else {
        return false;
    };
    let Some(connection) = connection() else {
        return false;
    };
    match connection.call_method(
        Some(DESTINATION),
        OBJECT_PATH,
        Some(INTERFACE),
        METHOD_CLOSE,
        &(id,),
    ) {
        Ok(_) => true,
        Err(error) => {
            tracing::debug!(target: LOG_TARGET, %error, "close notification skipped");
            false
        }
    }
}

/// Linux 没有要删的系统登记（desktop entry 归安装包管）。
pub(super) fn unregister() -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_required_is_critical_and_sticky() {
        assert_eq!(
            urgency_and_timeout(DesktopNotifyKind::ActionRequired),
            (URGENCY_CRITICAL, EXPIRE_NEVER)
        );
        assert_eq!(
            urgency_and_timeout(DesktopNotifyKind::Info),
            (URGENCY_NORMAL, EXPIRE_DEFAULT)
        );
    }

    #[test]
    fn ids_are_kept_per_tag_and_bounded() {
        remember("test-linux:approval:a1", 7);
        remember("test-linux:approval:a1", 9);
        assert_eq!(id_of("test-linux:approval:a1"), Some(9));
        for n in 0..(TRACKED_IDS_MAX * 2) {
            remember(&format!("test-linux:k{n}"), 1);
        }
        assert!(IDS.lock().unwrap().len() <= TRACKED_IDS_MAX);
        assert_eq!(id_of("test-linux:approval:a1"), None, "old ids age out");
        remember("test-linux:question:q1", 3);
        assert_eq!(take("test-linux:question:q1"), Some(3));
        assert_eq!(take("test-linux:question:q1"), None);
    }
}
