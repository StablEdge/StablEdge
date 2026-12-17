//! Windows toast 的内容与身份。纯函数，不碰 WinRT，任意平台都能单测。
//!
//! - 待用户处理（`action_required`）：`scenario="reminder"` + 「查看」/「关闭」按钮，常驻到用户点掉。
//!   reminder 没有按钮时系统会把它当普通 toast，几秒后自己收起，所以「关闭」按钮总是带上；
//!   它用系统 dismiss 动作，前端没给文案时由系统按界面语言显示。
//! - 纯信息（`info`）：`duration="long"`（约 25 秒），不常驻。
//! - 身份：tag 取卡片 / 问题 id，group 取对话 id（会话目标为 `conv:<id>`），互不覆盖；
//!   卡片在应用内处理后按同一对撤回。
//!
//! 图形版（`commands::desktop_notification`）与纯终端宿主（`notify::os`）共用。
//! 非 Windows 平台只用到身份推导（撤回在那里是空操作），XML 部分不参与编译期调用。
#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

use super::request::{DesktopNotifyKind, DesktopNotifyTarget, NotifyRequest};

/// Creators Update（15063）起 tag / group 上限 64 个 UTF-16 字符（此前 16）。
pub(crate) const TOAST_ID_MAX_UTF16: usize = 64;
/// 超长 id 截断后追加的哈希位数（FNV-1a 64 位的十六进制），保证截断后仍互不相同。
const TOAST_ID_HASH_HEX_LEN: usize = 16;
const TOAST_ID_HASH_SEPARATOR: char = '~';
const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
/// 没有对话归属的通知（任务调度完成等）共用的 group。
pub(crate) const TOAST_GROUP_GLOBAL: &str = "app";
/// 会话目标的 group 前缀：会话 id 与对话 id 是两套命名空间，加前缀避免同名时撞组。
pub(crate) const TOAST_GROUP_CONVERSATION_PREFIX: &str = "conv:";

/// 点击正文与「查看」按钮回传的参数（`ToastActivatedEventArgs.Arguments`）。
pub(crate) const TOAST_ARG_VIEW: &str = "view";
/// 系统 dismiss 动作的约定参数。
pub(crate) const TOAST_ARG_DISMISS: &str = "dismiss";
pub(crate) const TOAST_SCENARIO_REMINDER: &str = "reminder";
pub(crate) const TOAST_DURATION_LONG: &str = "long";
const TOAST_ACTIVATION_FOREGROUND: &str = "foreground";
const TOAST_ACTIVATION_SYSTEM: &str = "system";
/// 静音（提示音关了或静默替换）。
const TOAST_AUDIO_SILENT: &str = r#"<audio silent="true"/>"#;

/// 一条 toast 在通知中心里的身份。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ToastIdentity {
    pub tag: String,
    pub group: String,
}

/// 待处理通知上两个按钮的文案（前端按界面语言给出）。
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct ToastLabels<'a> {
    pub view: Option<&'a str>,
    pub dismiss: Option<&'a str>,
}

/// 交给 WinRT 的 toast：XML 负载、可选身份，以及是否只进通知中心（`SuppressPopup`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ToastSpec {
    pub xml: String,
    pub identity: Option<ToastIdentity>,
    pub suppress_popup: bool,
}

fn fnv1a64(raw: &str) -> u64 {
    raw.bytes().fold(FNV_OFFSET_BASIS, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(FNV_PRIME)
    })
}

/// 把 id 收进 tag / group 的长度上限。超长时保留前缀并追加整串的哈希：
/// 同一 id 总得到同一结果（撤回才对得上），不同 id 不会因截断撞到一起。
pub(crate) fn bounded_toast_id(raw: &str) -> String {
    if raw.encode_utf16().count() <= TOAST_ID_MAX_UTF16 {
        return raw.to_owned();
    }
    let keep = TOAST_ID_MAX_UTF16 - TOAST_ID_HASH_HEX_LEN - TOAST_ID_HASH_SEPARATOR.len_utf16();
    let mut prefix = String::new();
    let mut used = 0;
    for ch in raw.chars() {
        let width = ch.len_utf16();
        if used + width > keep {
            break;
        }
        used += width;
        prefix.push(ch);
    }
    format!(
        "{prefix}{TOAST_ID_HASH_SEPARATOR}{:0width$x}",
        fnv1a64(raw),
        width = TOAST_ID_HASH_HEX_LEN
    )
}

/// tag 为空时没有身份（系统各自独立展示，不能按 tag 撤回）。
pub(crate) fn toast_identity(
    tag: Option<&str>,
    target: Option<&DesktopNotifyTarget>,
) -> Option<ToastIdentity> {
    let tag = tag.map(str::trim).filter(|tag| !tag.is_empty())?;
    let group = match target {
        Some(DesktopNotifyTarget::Thread { thread_id, .. }) if !thread_id.is_empty() => {
            bounded_toast_id(thread_id)
        }
        Some(DesktopNotifyTarget::Conversation { id }) if !id.is_empty() => {
            bounded_toast_id(&format!("{TOAST_GROUP_CONVERSATION_PREFIX}{id}"))
        }
        _ => TOAST_GROUP_GLOBAL.to_owned(),
    };
    Some(ToastIdentity {
        tag: bounded_toast_id(tag),
        group,
    })
}

fn escape_xml(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn action_xml(content: &str, arguments: &str, activation: &str) -> String {
    format!(
        r#"<action content="{}" arguments="{arguments}" activationType="{activation}"/>"#,
        escape_xml(content)
    )
}

fn non_blank(label: Option<&str>) -> Option<&str> {
    label.map(str::trim).filter(|label| !label.is_empty())
}

fn reminder_actions(labels: ToastLabels<'_>) -> String {
    let view = non_blank(labels.view)
        .map(|label| action_xml(label, TOAST_ARG_VIEW, TOAST_ACTIVATION_FOREGROUND))
        .unwrap_or_default();
    // 系统 dismiss：content 留空时系统按界面语言显示「关闭」。
    let dismiss = action_xml(
        non_blank(labels.dismiss).unwrap_or_default(),
        TOAST_ARG_DISMISS,
        TOAST_ACTIVATION_SYSTEM,
    );
    format!("<actions>{view}{dismiss}</actions>")
}

/// 按分类拼 toast XML。`launch` 让点击正文与「查看」走同一条激活路径；`silent` 时加静音。
pub(crate) fn toast_xml(
    kind: DesktopNotifyKind,
    title: &str,
    body: &str,
    labels: ToastLabels<'_>,
    silent: bool,
) -> String {
    let (behavior, actions) = match kind {
        DesktopNotifyKind::ActionRequired => (
            format!(r#"scenario="{TOAST_SCENARIO_REMINDER}""#),
            reminder_actions(labels),
        ),
        DesktopNotifyKind::Info => (
            format!(r#"duration="{TOAST_DURATION_LONG}""#),
            String::new(),
        ),
    };
    let audio = if silent { TOAST_AUDIO_SILENT } else { "" };
    format!(
        r#"<toast launch="{TOAST_ARG_VIEW}" {behavior}><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual>{actions}{audio}</toast>"#,
        escape_xml(title),
        escape_xml(body)
    )
}

/// 显式 tag 优先；旧调用方没传 tag 时用去重键，至少让同一事件只占一张卡（[`NotifyRequest::effective_tag`]）。
pub(crate) fn build_toast(request: &NotifyRequest) -> ToastSpec {
    let tag = request.effective_tag();
    ToastSpec {
        xml: toast_xml(
            request.kind,
            &request.title,
            &request.body,
            ToastLabels {
                view: request.view_label.as_deref(),
                dismiss: request.dismiss_label.as_deref(),
            },
            request.silent,
        ),
        identity: toast_identity(tag, request.target.as_ref()),
        suppress_popup: request.quiet,
    }
}

#[cfg(test)]
#[path = "toast_tests.rs"]
mod tests;
