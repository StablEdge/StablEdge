//! 每台手机认不认得收件类推送（系统通知方案 D9，配对方案 §6.23）。
//!
//! 新 App 在 `auth.hello` / `pair.hello` 的 `caps` 里声明 `inbox`。推送时手机不在线，所以把每台设备
//! 最近一次握手有没有声明记进账本（`CompanionFile.inbox_caps`，吊销设备时一起删）；从没记过的按
//! 「没声明」。离线推送据此选 kind：没声明的收到 `other`（中转按通用文案兜底，旧 App 不会
//! 显示键名），见 [`super::relay::push_kind::PushKind::for_device`]。
use super::devices::CompanionFile;
use super::service::{companion_path, SERVICE};

/// 账本里这台设备是否声明过 `inbox`。
pub(super) fn declared(file: &CompanionFile, device_id: &str) -> bool {
    file.inbox_caps.contains(device_id)
}

/// 把这次握手的声明写进账本；和账本里一样时不写盘。返回是否有变化。
fn apply(file: &mut CompanionFile, device_id: &str, inbox: bool) -> bool {
    if inbox {
        file.inbox_caps.insert(device_id.to_owned())
    } else {
        file.inbox_caps.remove(device_id)
    }
}

/// 会话建立时（[`super::phone_cards::session`]）在后台记下这次握手的声明。
pub(super) fn remember(device_id: &str, inbox: bool) {
    let device_id = device_id.to_owned();
    crate::runtime::spawn_background(async move {
        let _guard = SERVICE.ledger_lock.lock().await;
        let path = companion_path();
        let mut file = CompanionFile::load(&path);
        // 握手和吊销赛跑：设备已不在账本就不再记。
        if file.device(&device_id).is_none() || !apply(&mut file, &device_id, inbox) {
            return;
        }
        if let Err(error) = file.save(&path) {
            tracing::warn!(%error, "mobile inbox caps not saved");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::relay::push_kind::PushKind;
    use super::*;

    #[test]
    fn declaration_follows_the_latest_hello() {
        let mut file = CompanionFile::default();
        assert!(!declared(&file, "a"), "never declared counts as no");
        assert!(apply(&mut file, "a", true));
        assert!(!apply(&mut file, "a", true), "unchanged is not rewritten");
        assert!(declared(&file, "a"));
        assert_eq!(
            PushKind::TodoNew.for_device(declared(&file, "a")),
            PushKind::TodoNew
        );
        assert!(
            apply(&mut file, "a", false),
            "an old app reinstalled drops it"
        );
        assert_eq!(
            PushKind::ChannelInbound.for_device(declared(&file, "a")),
            PushKind::Other
        );
    }
}
