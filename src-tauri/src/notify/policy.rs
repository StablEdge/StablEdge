//! 系统通知的统一闸门（两种宿主共用）：图形版 `desktop_notify` 与纯终端宿主 [`super::deliver`]
//! 在 120 秒去重之后都先过 [`gate`]。
//!
//! 顺序（[`decide`]）：总开关 → 主题开关 → 免打扰（待处理 [`Decision::ShowQuiet`]，纯信息
//! [`Decision::Drop`]）→ 同 tag [`GROUP_THROTTLE`] 内只出一次横幅、全局 [`BANNER_WINDOW`] 内最多
//! [`BANNERS_PER_WINDOW`] 次（待处理不计）。之后 [`present`] 按提示音与 `notify.preview` 定静音和文字：
//! 标题只写来源和件数、正文放内容是调用方的约定，`source` 档清正文，`none` 档换成通用标题、清正文和参数。
//! 改写在所有出口之前，终端桥收到的也是改写后的。
//!
//! 纯终端宿主用 [`screen`]：待办、消息两个主题被判 [`Decision::Drop`] 时仍给终端桥一条只计数的
//! （[`Screened::CountOnly`]，静默、静音、已改写）：终端状态栏相当于图形版的应用内角标，关了通知、免打扰时照涨。

use std::collections::{BTreeMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::Timelike;

use super::prefs::{self, NotifyPrefs, Preview};
use super::request::{DesktopNotifyKind, NotifyRequest, NotifyTopic};
use super::LOG_TARGET;

/// 同一合并组（tag）两次横幅之间至少隔这么久；窗口内的更新静默替换。
pub(crate) const GROUP_THROTTLE: Duration = Duration::from_secs(60);
/// 全局横幅上限的统计窗口与次数。
pub(crate) const BANNER_WINDOW: Duration = Duration::from_secs(60);
pub(crate) const BANNERS_PER_WINDOW: usize = 3;
/// 记着最近横幅时间的 tag 数（超出丢最早的）。
const TRACKED_TAGS_MAX: usize = 256;
/// `none` 档的通用标题（示例卡 v2 在 chat 语言包里加）。
pub(crate) const GENERIC_TITLE_KEY: &str = "chat:osNotify.generic.title";
const MINUTES_PER_HOUR: u32 = 60;

/// 闸门的结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Decision {
    /// 照常弹。
    Show,
    /// 只进通知中心，不弹横幅、不响。
    ShowQuiet,
    /// 不发。
    Drop,
}

/// 判定用的时刻。
#[derive(Debug, Clone, Copy)]
pub(crate) struct Clock {
    pub instant: Instant,
    pub epoch_ms: i64,
    /// 本机时间一天里的第几分钟。
    pub local_minute: u16,
}

impl Clock {
    fn now() -> Self {
        let local = chrono::Local::now();
        let minute = local.hour() * MINUTES_PER_HOUR + local.minute();
        Self {
            instant: Instant::now(),
            epoch_ms: local.timestamp_millis(),
            local_minute: u16::try_from(minute).unwrap_or_default(),
        }
    }
}

/// 横幅节流的状态。
#[derive(Debug, Default)]
pub(crate) struct Throttle {
    last_banner: VecDeque<(String, Instant)>,
    banners: VecDeque<Instant>,
}

impl Throttle {
    const fn new() -> Self {
        Self {
            last_banner: VecDeque::new(),
            banners: VecDeque::new(),
        }
    }

    fn group_recent(&self, tag: &str, now: Instant) -> bool {
        self.last_banner
            .iter()
            .any(|(seen, at)| seen == tag && now.saturating_duration_since(*at) < GROUP_THROTTLE)
    }

    fn over_cap(&mut self, now: Instant) -> bool {
        while self
            .banners
            .front()
            .is_some_and(|at| now.saturating_duration_since(*at) >= BANNER_WINDOW)
        {
            self.banners.pop_front();
        }
        self.banners.len() >= BANNERS_PER_WINDOW
    }

    fn record(&mut self, tag: Option<&str>, now: Instant) {
        self.banners.push_back(now);
        let Some(tag) = tag else {
            return;
        };
        self.last_banner.retain(|(seen, _)| seen != tag);
        if self.last_banner.len() >= TRACKED_TAGS_MAX {
            self.last_banner.pop_front();
        }
        self.last_banner.push_back((tag.to_owned(), now));
    }
}

/// 这一条弹不弹、怎么弹（会记下横幅，供下一条节流）。
pub(crate) fn decide(
    request: &NotifyRequest,
    prefs: &NotifyPrefs,
    clock: &Clock,
    throttle: &mut Throttle,
) -> Decision {
    if !prefs.enabled || prefs.muted.contains(&request.topic()) {
        return Decision::Drop;
    }
    let action = request.kind == DesktopNotifyKind::ActionRequired;
    if prefs.dnd_active(clock.epoch_ms, clock.local_minute) {
        return if action {
            Decision::ShowQuiet
        } else {
            Decision::Drop
        };
    }
    if action {
        return Decision::Show;
    }
    let tag = request.effective_tag();
    if tag.is_some_and(|tag| throttle.group_recent(tag, clock.instant))
        || throttle.over_cap(clock.instant)
    {
        return Decision::ShowQuiet;
    }
    throttle.record(tag, clock.instant);
    Decision::Show
}

/// 按结论与设置定静音和文字；`generic_title` 只在 `none` 档调用。
pub(crate) fn present(
    request: &mut NotifyRequest,
    prefs: &NotifyPrefs,
    decision: Decision,
    generic_title: impl FnOnce() -> String,
) {
    request.quiet = decision == Decision::ShowQuiet;
    request.silent = request.quiet || !prefs.sound;
    match prefs.preview {
        Preview::Full => {}
        Preview::Source => {
            request.body.clear();
            request.body_key = None;
        }
        Preview::Hidden => {
            request.title = generic_title();
            request.title_key = Some(GENERIC_TITLE_KEY.to_owned());
            request.body.clear();
            request.body_key = None;
            request.params.clear();
        }
    }
}

/// 闸门结论加改写好的请求。
#[derive(Debug)]
pub(crate) enum Screened {
    /// 照常投各出口（`quiet` / `silent` 已定）。
    Deliver(NotifyRequest),
    /// 不发系统通知，只给终端桥计数（静默、静音）。
    CountOnly(NotifyRequest),
    /// 什么都不发。
    Dropped,
}

/// 被判不发时还要不要给终端桥计数：只有待办和消息（对应图形版的角标）。
pub(crate) fn counts_when_dropped(request: &NotifyRequest) -> bool {
    matches!(request.topic(), NotifyTopic::Todo | NotifyTopic::Message)
}

/// 按结论改写（不碰节流状态）。
pub(crate) fn screened(
    mut request: NotifyRequest,
    prefs: &NotifyPrefs,
    decision: Decision,
    generic_title: impl FnOnce() -> String,
) -> Screened {
    if decision == Decision::Drop {
        if !counts_when_dropped(&request) {
            return Screened::Dropped;
        }
        present(&mut request, prefs, Decision::ShowQuiet, generic_title);
        return Screened::CountOnly(request);
    }
    present(&mut request, prefs, decision, generic_title);
    Screened::Deliver(request)
}

static THROTTLE: Mutex<Throttle> = Mutex::new(Throttle::new());

fn generic_title() -> String {
    super::text::render(
        super::text::ui_locale(),
        GENERIC_TITLE_KEY,
        &BTreeMap::new(),
    )
}

/// 过闸门（会记下横幅，供下一条节流）。
pub(crate) fn screen(request: NotifyRequest) -> Screened {
    let prefs = prefs::current();
    let decision = {
        let mut throttle = THROTTLE.lock().unwrap_or_else(|e| e.into_inner());
        decide(&request, &prefs, &Clock::now(), &mut throttle)
    };
    tracing::debug!(
        target: LOG_TARGET,
        ?decision,
        topic = request.topic().as_str(),
        "notify gate"
    );
    screened(request, &prefs, decision, generic_title)
}

/// 过闸门：不发系统通知时返回 `None`，否则返回改写好的请求（图形版命令用，没有终端桥）。
pub(crate) fn gate(request: NotifyRequest) -> Option<NotifyRequest> {
    match screen(request) {
        Screened::Deliver(request) => Some(request),
        Screened::CountOnly(_) | Screened::Dropped => None,
    }
}

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;
