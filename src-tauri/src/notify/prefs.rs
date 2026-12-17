//! 通知设置（UI 偏好表，图形版设置页写、两种宿主读同一份；键见 `.scratch-review/os-notify/方案.md` 第 5、6 节）。
//!
//! 值的格式：开关是 `"true"` / `"false"`（缺失或别的值按默认）；`notify.preview` 是 `full` / `source` /
//! `none`；`notify.dnd.until` 是 Unix 毫秒；`notify.dnd.schedule` 是 JSON
//! `{"enabled":true,"start":"22:00","end":"08:00"}`（本机时间，`end` 早于 `start` 时跨零点）。
//! 读一次缓存 [`CACHE_TTL`]，改了设置最多这么久后生效。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;

use super::request::NotifyTopic;

/// UI 偏好键。
pub(crate) mod keys {
    /// 总开关。
    pub const ENABLED: &str = "notify.enabled";
    /// 主题开关的前缀，后接 [`crate::notify::request::NotifyTopic::as_str`]。
    pub const TOPIC_PREFIX: &str = "notify.cat.";
    /// 通知里显示多少内容。
    pub const PREVIEW: &str = "notify.preview";
    /// 提示音。
    pub const SOUND: &str = "notify.sound";
    /// 免打扰时段。
    pub const DND_SCHEDULE: &str = "notify.dnd.schedule";
    /// 临时暂停到（Unix 毫秒）。
    pub const DND_UNTIL: &str = "notify.dnd.until";
}

const VALUE_TRUE: &str = "true";
const VALUE_FALSE: &str = "false";
const PREVIEW_SOURCE: &str = "source";
const PREVIEW_NONE: &str = "none";
const CLOCK_SEPARATOR: char = ':';
const MINUTES_PER_HOUR: u16 = 60;
const HOURS_PER_DAY: u16 = 24;
/// 设置缓存多久。
pub(crate) const CACHE_TTL: Duration = Duration::from_secs(5);

/// 通知里显示多少内容。按声明顺序越往后越严（企业上限取更严的一档靠这个顺序）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Preview {
    /// 标题加正文。
    #[default]
    Full,
    /// 只留标题（来源和件数）。
    Source,
    /// 只写「StablEdge 有新通知」。
    Hidden,
}

/// 免打扰时段（一天里的分钟数，左闭右开；`end` 小于 `start` 时跨零点，相等时不生效）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct DndWindow {
    pub start: u16,
    pub end: u16,
}

impl DndWindow {
    pub(crate) fn contains(self, minute: u16) -> bool {
        if self.start <= self.end {
            (self.start..self.end).contains(&minute)
        } else {
            minute >= self.start || minute < self.end
        }
    }
}

/// 一份通知设置。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NotifyPrefs {
    pub enabled: bool,
    /// 关掉的主题。
    pub muted: Vec<NotifyTopic>,
    pub preview: Preview,
    pub sound: bool,
    pub dnd_window: Option<DndWindow>,
    pub dnd_until_ms: Option<i64>,
}

impl Default for NotifyPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            muted: Vec::new(),
            preview: Preview::Full,
            sound: true,
            dnd_window: None,
            dnd_until_ms: None,
        }
    }
}

impl NotifyPrefs {
    /// 现在是否免打扰（临时暂停没到点，或在时段内）。
    pub(crate) fn dnd_active(&self, epoch_ms: i64, local_minute: u16) -> bool {
        self.dnd_until_ms.is_some_and(|until| epoch_ms < until)
            || self
                .dnd_window
                .is_some_and(|window| window.contains(local_minute))
    }
}

#[derive(Deserialize)]
struct ScheduleRaw {
    enabled: bool,
    start: String,
    end: String,
}

fn flag(raw: Option<String>, default: bool) -> bool {
    match raw.as_deref() {
        Some(VALUE_TRUE) => true,
        Some(VALUE_FALSE) => false,
        _ => default,
    }
}

fn preview(raw: Option<String>) -> Preview {
    match raw.as_deref() {
        Some(PREVIEW_SOURCE) => Preview::Source,
        Some(PREVIEW_NONE) => Preview::Hidden,
        // `full`、缺失和别的值都按默认。
        _ => Preview::Full,
    }
}

/// `HH:MM` → 一天里的分钟数。
fn minute_of_day(raw: &str) -> Option<u16> {
    let (hour, minute) = raw.trim().split_once(CLOCK_SEPARATOR)?;
    let hour: u16 = hour.parse().ok()?;
    let minute: u16 = minute.parse().ok()?;
    (hour < HOURS_PER_DAY && minute < MINUTES_PER_HOUR).then_some(hour * MINUTES_PER_HOUR + minute)
}

fn dnd_window(raw: Option<String>) -> Option<DndWindow> {
    let schedule: ScheduleRaw = serde_json::from_str(&raw?).ok()?;
    if !schedule.enabled {
        return None;
    }
    Some(DndWindow {
        start: minute_of_day(&schedule.start)?,
        end: minute_of_day(&schedule.end)?,
    })
}

/// 按读偏好的函数拼出一份设置（缺的、坏的按默认）。
pub(crate) fn parse(read: impl Fn(&str) -> Option<String>) -> NotifyPrefs {
    let defaults = NotifyPrefs::default();
    NotifyPrefs {
        enabled: flag(read(keys::ENABLED), defaults.enabled),
        muted: NotifyTopic::ALL
            .into_iter()
            .filter(|topic| {
                !flag(
                    read(&format!("{}{}", keys::TOPIC_PREFIX, topic.as_str())),
                    true,
                )
            })
            .collect(),
        preview: preview(read(keys::PREVIEW)),
        sound: flag(read(keys::SOUND), defaults.sound),
        dnd_window: dnd_window(read(keys::DND_SCHEDULE)),
        dnd_until_ms: read(keys::DND_UNTIL).and_then(|raw| raw.trim().parse().ok()),
    }
}

static CACHE: Mutex<Option<(Instant, NotifyPrefs)>> = Mutex::new(None);

/// 当前设置：用户设置（缓存 [`CACHE_TTL`]）套上企业上限（不缓存，变了立即生效）。
pub(crate) fn current() -> NotifyPrefs {
    let mut prefs = stored();
    prefs.preview =
        super::policy_cap::effective(prefs.preview, super::policy_cap::get().preview_max);
    prefs
}

/// 用户自己的设置（缓存 [`CACHE_TTL`]）；没有 `AppState` 时按默认。
fn stored() -> NotifyPrefs {
    let mut slot = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((read_at, prefs)) = slot.as_ref() {
        if read_at.elapsed() < CACHE_TTL {
            return prefs.clone();
        }
    }
    let prefs = match crate::host::try_app_state() {
        Some(state) => {
            let root = state.user_root();
            parse(|key| crate::commands::ui_preferences::read_preference(&root, key))
        }
        None => NotifyPrefs::default(),
    };
    *slot = Some((Instant::now(), prefs.clone()));
    prefs
}

#[cfg(test)]
#[path = "prefs_tests.rs"]
mod tests;
