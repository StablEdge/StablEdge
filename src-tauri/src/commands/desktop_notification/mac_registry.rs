//! macOS 在途通知的登记与撤回定位。纯逻辑，不碰 AppKit，任意平台都能单测。
//!
//! `mac-notification-sys` 在库内部给每条通知生成随机 UUID 作 identifier，调用方拿不到，
//! 所以撤回不能直接按 identifier 删。这里给每条发出的通知记一条：身份（与 Windows 同一套
//! tag / group 推导）+ 标题正文。撤回时取出该条，算出它在「同标题正文、仍在途」的通知里
//! 按发送先后排第几（`rank`）；宿主再在通知中心已投递列表里按同样内容、按投递时间排序后取
//! 同一位次删除。内容不同的通知互不干扰；内容相同的（如两个对话各自的「方案已生成」）靠位次区分。
//!
//! 点击回调要把发送时的 `target` 原样带回：发送时序列化成 JSON 存着，回调时不解构直接发出，
//! 前端以后给 target 加字段不用改这里。
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use super::toast::{toast_identity, ToastIdentity};
use super::{DesktopNotifyRequest, DesktopNotifyTarget};
use serde::Serialize;

/// 在途登记上限。正常远低于此（用户处理 / 系统收起后会注销）；超出时丢最早的一条，
/// 只影响那条的撤回。
pub(super) const MAC_REGISTRY_CAPACITY: usize = 256;

/// 用来在通知中心里认出一条通知的内容。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct NoticeContent {
    pub title: String,
    pub body: String,
}

/// 撤回一条通知所需的信息：内容 + 在同内容在途通知里的发送位次（从 0 起）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RetractPlan {
    pub content: NoticeContent,
    pub rank: usize,
}

#[derive(Debug, Clone)]
struct Entry {
    seq: u64,
    identity: Option<ToastIdentity>,
    content: NoticeContent,
}

/// 在途通知表，按发送先后排列。
#[derive(Debug, Default)]
pub(super) struct MacRegistry {
    next_seq: u64,
    entries: Vec<Entry>,
}

impl MacRegistry {
    pub const fn new() -> Self {
        Self {
            next_seq: 0,
            entries: Vec::new(),
        }
    }

    /// 登记一条将要发出的通知，返回它的序号。同一身份已有在途通知时把旧的取出来交给调用方
    /// 撤回——与 Windows 同 tag + group 原地顶替一致，同一张卡不会并排两条。
    pub fn register(
        &mut self,
        identity: Option<ToastIdentity>,
        content: NoticeContent,
    ) -> (u64, Option<RetractPlan>) {
        let replaced = identity.as_ref().and_then(|identity| self.take(identity));
        if self.entries.len() >= MAC_REGISTRY_CAPACITY {
            self.entries.remove(0);
        }
        self.next_seq += 1;
        let seq = self.next_seq;
        self.entries.push(Entry {
            seq,
            identity,
            content,
        });
        (seq, replaced)
    }

    /// 通知已结束（点击、关闭、被系统收起或撤回）：注销。重复注销是空操作。
    pub fn finish(&mut self, seq: u64) {
        self.entries.retain(|entry| entry.seq != seq);
    }

    /// 按身份取出一条在途通知的撤回计划；没有则返回 `None`。
    pub fn take(&mut self, identity: &ToastIdentity) -> Option<RetractPlan> {
        let position = self
            .entries
            .iter()
            .position(|entry| entry.identity.as_ref() == Some(identity))?;
        let entry = self.entries.remove(position);
        let rank = self.entries[..position]
            .iter()
            .filter(|earlier| earlier.content == entry.content)
            .count();
        Some(RetractPlan {
            content: entry.content,
            rank,
        })
    }

    #[cfg(test)]
    pub fn in_flight(&self) -> usize {
        self.entries.len()
    }
}

/// 在按投递时间排好的同内容通知里选要删的下标。数量对不上（例如有一条已被系统收起但回调
/// 还没到）时退到最后一条：宁可删一条同内容的，也不让已处理的卡片的通知一直挂着。
pub(super) fn pick_delivered(rank: usize, count: usize) -> Option<usize> {
    count.checked_sub(1).map(|last| rank.min(last))
}

/// 与 `toast::build_toast` 相同的身份推导：显式 tag 优先，没有时退到去重键。
pub(super) fn request_identity(request: &DesktopNotifyRequest) -> Option<ToastIdentity> {
    let tag = request
        .tag
        .as_deref()
        .filter(|tag| !tag.trim().is_empty())
        .or(request.dedupe_key.as_deref());
    toast_identity(tag, request.target.as_ref())
}

/// 发送时把 target 序列化存起来，点击回调原样带回。
pub(super) fn stored_target(target: Option<&DesktopNotifyTarget>) -> Option<serde_json::Value> {
    target.and_then(|target| serde_json::to_value(target).ok())
}

/// macOS 的 `desktop_notification_activated` payload：与 Windows 的 `{ target }` 同形，
/// `target` 是发送时序列化的原值。
#[derive(Debug, Clone, Serialize)]
pub(super) struct StoredActivatedPayload {
    pub target: serde_json::Value,
}

#[cfg(test)]
#[path = "mac_registry_tests.rs"]
mod tests;
