//! 图形版 `desktop_notify` 接到通知核心：转成 [`NotifyRequest`]，过统一闸门（[`crate::notify::policy`]，
//! 开关、免打扰、节流、静音、隐私改写），两种宿主同一套规则；以及命令的结果 [`DesktopNotifyOutcome`]。

use super::DesktopNotifyRequest;
use crate::notify::request::NotifyRequest;
use serde::Serialize;
use specta::Type;

/// `desktop_notify` 的结果（跨进程契约）。判定顺序：先去重，再看前台（只对 `background_only`），
/// 最后过闸门。前端只在 [`Self::Foreground`] 时改走应用内提示；`Dropped` 不走（用户关了就是关了）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DesktopNotifyOutcome {
    /// 弹了。
    Shown,
    /// 弹了，但只进通知中心、不弹横幅、不响（同组节流、横幅上限、免打扰时段里的待处理）。
    ShownQuiet,
    /// `background_only`：归属窗口在前台，并正展示目标对话。没弹，前端什么都不做。
    Watching,
    /// `background_only`：归属窗口在前台，但没在展示目标对话（目标不是对话时只看窗口在不在前台）。
    /// 没弹，前端走应用内提示。
    Foreground,
    /// 同一去重键在 TTL 内已报过（别的窗口或前一次），这次什么都没做。
    Duplicate,
    /// 总开关、主题开关或免打扰挡下，没弹。
    Dropped,
}

/// 归属窗口在前台时的结果：正展示目标对话算 `Watching`，否则 `Foreground`。
pub(super) fn in_front(showing_target: bool) -> DesktopNotifyOutcome {
    if showing_target {
        DesktopNotifyOutcome::Watching
    } else {
        DesktopNotifyOutcome::Foreground
    }
}

/// 过了闸门并已交给系统后的结果。
pub(super) fn shown(gated: &NotifyRequest) -> DesktopNotifyOutcome {
    if gated.quiet {
        DesktopNotifyOutcome::ShownQuiet
    } else {
        DesktopNotifyOutcome::Shown
    }
}

/// 转成通知核心的形状（toast XML 与身份在那里拼）；图形版没有语言键。
impl From<&DesktopNotifyRequest> for NotifyRequest {
    fn from(request: &DesktopNotifyRequest) -> Self {
        Self {
            title: request.title.clone(),
            body: request.body.clone(),
            target: request.target.clone(),
            dedupe_key: request.dedupe_key.clone(),
            background_only: request.background_only,
            kind: request.kind,
            tag: request.tag.clone(),
            view_label: request.view_label.clone(),
            dismiss_label: request.dismiss_label.clone(),
            topic: request.topic,
            ..Self::default()
        }
    }
}

/// 过闸门；不发时返回 `None`，否则返回改写好的请求（已定好 `quiet` / `silent`）。
pub(super) fn gate(request: &DesktopNotifyRequest) -> Option<NotifyRequest> {
    crate::notify::policy::gate(NotifyRequest::from(request))
}

/// macOS 的发送仍吃图形版请求：只把改写后的文字带回去（静音、静默在那里不区分）。
#[cfg(target_os = "macos")]
pub(super) fn rewritten(
    request: DesktopNotifyRequest,
    gated: &NotifyRequest,
) -> DesktopNotifyRequest {
    DesktopNotifyRequest {
        title: gated.title.clone(),
        body: gated.body.clone(),
        ..request
    }
}
