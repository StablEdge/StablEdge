//! 手机看到的形态差异（总对齐稿 v0.3 §14.4、§14.7）：业务代码只经这里读能力位与形态标签。
//!
//! * 电脑名：Me 加后缀「（StablEdge Me）」，同一台电脑装了几个形态时手机里能分清；
//! * 通知：Me 的标题前加「StablEdge Me · 」（老手机只显示 `t`/`b`），加密明文另带 `app_id`；
//! * `features`：没有 UB 时云知识库与同事确认下发 false，手机据此隐藏入口；
//! * 业务帧：没有 UB 时 `kb.*` 与云盘下载在宿主直接回 `unsupported`，不转给前端；
//! * 直连 APNs（`.p8` 放在用户电脑上的自测通道）：能力位 `MOBILE_DIRECT_APNS` 关时只走中转。
//!
//! 团队版标签为空、能力位全开，输出与 domode 相同（`features` 多一个 `cloud_knowledge: true`）。
use super::protocol::{Features, BUSINESS_TYPES, FEATURES};
use super::push::{self, MobilePushResult};
use super::relay::notify_crypto::Notice;
use super::service::{app_id, computer_name};
use crate::flavor::{caps, MOBILE_LABEL};

/// 知识库类业务帧的前缀（`kb.entries`、`kb.doc.save` 等，都要 UB 登录态）。
const KB_FRAME_PREFIX: &str = "kb.";
/// 通知标题里标签与原标题之间的分隔。
const TITLE_SEPARATOR: &str = " · ";

fn labeled_name(name: String, label: Option<&str>) -> String {
    match label {
        Some(label) => format!("{name}（{label}）"),
        None => name,
    }
}

fn labeled_title(title: String, label: Option<&str>) -> String {
    match label {
        Some(label) => format!("{label}{TITLE_SEPARATOR}{title}"),
        None => title,
    }
}

/// 下发给手机的电脑名（`computer.name`、二维码 `n=`）。
pub(super) fn display_name() -> String {
    labeled_name(computer_name(), MOBILE_LABEL)
}

/// 发出前给通知按形态加标题前缀与 `app_id`（截短仍由 `notify_crypto::plaintext` 负责）。
/// 团队版原样返回（调用方已填的 `app_id` 也不动）。
pub(super) fn labeled(notice: &Notice) -> Notice {
    let Some(label) = MOBILE_LABEL else {
        return notice.clone();
    };
    Notice {
        title: labeled_title(notice.title.clone(), Some(label)),
        app_id: Some(app_id()),
        ..notice.clone()
    }
}

/// 直连 APNs 发一条；能力位关着时什么都不发，按“没有直连设备”返回空列表。
pub(super) async fn direct_apns(
    apns: &serde_json::Value,
    skip: &[String],
) -> Result<Vec<MobilePushResult>, String> {
    if !caps::MOBILE_DIRECT_APNS {
        return Ok(Vec::new());
    }
    push::notify(apns, skip).await
}

fn features_with(ub_services: bool) -> Features {
    Features {
        kb: FEATURES.kb && ub_services,
        cloud_knowledge: FEATURES.cloud_knowledge && ub_services,
        colleague_confirm: FEATURES.colleague_confirm && ub_services,
        ..FEATURES
    }
}

/// `pair.accepted` / `auth.ok` 的 `features`。
pub(super) fn phone_features() -> Features {
    features_with(caps::UB_SERVICES)
}

fn accepts_with(kind: &str, cloud_download: bool, ub_services: bool) -> bool {
    if !ub_services && (cloud_download || kind.starts_with(KB_FRAME_PREFIX)) {
        return false;
    }
    cloud_download || BUSINESS_TYPES.contains(&kind)
}

/// 这条业务帧要不要转给前端；`cloud_download` 是云盘下载帧（要 UB 登录态）。
pub(super) fn accepts_business(kind: &str, cloud_download: bool) -> bool {
    accepts_with(kind, cloud_download, caps::UB_SERVICES)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_only_when_flavor_has_one() {
        assert_eq!(labeled_name("PC".into(), None), "PC");
        assert_eq!(
            labeled_name("PC".into(), Some("StablEdge Me")),
            "PC（StablEdge Me）"
        );
        assert_eq!(labeled_title("完成".into(), None), "完成");
        assert_eq!(
            labeled_title("完成".into(), Some("StablEdge Me")),
            "StablEdge Me · 完成"
        );
    }

    #[test]
    fn features_drop_ub_items_without_ub() {
        let me = serde_json::to_value(features_with(false)).unwrap();
        assert_eq!(me["cloud_knowledge"], false);
        assert_eq!(me["colleague_confirm"], false);
        assert_eq!(me["kb"], false);
        assert_eq!(me["secret_input"], true);
        let team = serde_json::to_value(features_with(true)).unwrap();
        assert_eq!(team["cloud_knowledge"], true);
        assert_eq!(team["colleague_confirm"], true);
    }

    #[test]
    fn kb_and_cloud_frames_need_ub() {
        assert!(accepts_with("kb.list", false, true));
        assert!(accepts_with("sync", true, true));
        assert!(!accepts_with("kb.list", false, false));
        assert!(!accepts_with("sync", true, false));
        assert!(accepts_with("message.send", false, false));
        assert!(!accepts_with("nope", false, true));
    }
}
