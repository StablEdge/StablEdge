//! 专注条（输入框上方一行）的文字与排版：`专注中 · 15:03 起 · 1 pwsh · D:\proj · 2 微信 已屏蔽/裁切
//! · +3 … Esc 或 /focus stop 结束`。按显示宽度排（英文通常更长，不假设字数）；放不下的目标收成 `+N`，
//! 再放不下就先丢右边的提示。排版是纯函数，配色在 `ui::focus`。

use super::text::{clock_of, lost_text};
use crate::i18n::{t, tf};
use crate::protocol::focus::FocusStatus;
use crate::text::{truncate, width};

/// 段与段之间。
pub const SEP: &str = " · ";
/// 单个目标名最多占几格（太长的窗口标题截掉）。
pub const TARGET_MAX: usize = 28;
/// 第一个目标再窄也要留这么多格给名字，否则整个收成 `+N`。
pub const TARGET_MIN: usize = 6;
/// 右边提示和左边内容之间至少空几格。
pub const HINT_GAP: usize = 2;

/// 一段文字的角色（决定配色）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Seg {
    Badge,
    Sep,
    Time,
    Warn,
    Index,
    Target,
    Mark,
    Lost,
    More,
    Hint,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Part {
    pub text: String,
    pub seg: Seg,
}

fn part(text: impl Into<String>, seg: Seg) -> Part {
    Part {
        text: text.into(),
        seg,
    }
}

/// 一个目标在条上的文字。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TargetText {
    pub label: String,
    /// 设过屏蔽或裁切的标记。
    pub mark: Option<String>,
    /// 丢失时的短原因。
    pub lost: Option<String>,
}

/// 已经取好文案的专注条内容。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BarText {
    pub badge: String,
    pub since: String,
    /// 限速时的提示。
    pub rate: Option<String>,
    pub targets: Vec<TargetText>,
    pub hint: String,
}

/// 从状态取文案。`hint` 是右端那句（平时「Esc 或 /focus stop 结束」，等小窗时换成等待说明）。
pub fn bar_text(status: &FocusStatus, now_ms: i64, hint: String) -> BarText {
    let targets = status
        .watches
        .iter()
        .map(|w| TargetText {
            label: w.label.clone(),
            mark: w.regions_set.then(|| t("tui:focus.bar.regionsShort")),
            lost: w.is_lost().then(|| lost_text(w.lost.as_deref())),
        })
        .collect();
    let time = clock_of(status.started_at_ms);
    BarText {
        badge: t("chat:focus.watch.active"),
        since: tf("tui:focus.bar.since", &[("time", &time)]),
        rate: status
            .rate_limited(now_ms)
            .then(|| t("tui:focus.bar.rateLimited")),
        targets,
        hint,
    }
}

fn parts_width(parts: &[Part]) -> usize {
    parts.iter().map(|p| width(&p.text)).sum()
}

fn target_parts(i: usize, target: &TargetText, label: String) -> Vec<Part> {
    let mut out = vec![
        part(SEP, Seg::Sep),
        part(format!("{} ", i + 1), Seg::Index),
        part(label, Seg::Target),
    ];
    if let Some(mark) = &target.mark {
        out.push(part(format!(" {mark}"), Seg::Mark));
    }
    if let Some(lost) = &target.lost {
        out.push(part(format!(" {lost}"), Seg::Lost));
    }
    out
}

fn more_parts(rest: usize) -> Vec<Part> {
    vec![part(SEP, Seg::Sep), part(format!("+{rest}"), Seg::More)]
}

/// 排成一行：返回（左边各段，右端提示）。左边总宽 + 提示 + 间隔不超过 `w`。
pub fn layout(text: &BarText, w: usize) -> (Vec<Part>, Option<Part>) {
    let mut left = vec![
        part(" ", Seg::Sep),
        part(text.badge.clone(), Seg::Badge),
        part(SEP, Seg::Sep),
        part(text.since.clone(), Seg::Time),
    ];
    if let Some(rate) = &text.rate {
        left.push(part(SEP, Seg::Sep));
        left.push(part(rate.clone(), Seg::Warn));
    }
    let fixed = parts_width(&left);
    let hint_w = width(&text.hint) + HINT_GAP + 1;
    let first_need = text
        .targets
        .first()
        .map_or(0, |_| width(SEP) + TARGET_MIN + 3);
    let hint = (fixed + first_need + hint_w <= w && !text.hint.is_empty())
        .then(|| part(format!("{} ", text.hint), Seg::Hint));
    let room = w.saturating_sub(fixed + hint.as_ref().map_or(0, |_| hint_w));
    let n = text.targets.len();
    let mut used = 0;
    let mut shown = 0;
    for (i, target) in text.targets.iter().enumerate() {
        let rest = n - i - 1;
        let reserve = if rest > 0 {
            parts_width(&more_parts(rest))
        } else {
            0
        };
        let label = truncate(&target.label, TARGET_MAX);
        let parts = target_parts(i, target, label);
        let need = parts_width(&parts);
        if used + need + reserve <= room {
            used += need;
            left.extend(parts);
            shown += 1;
            continue;
        }
        if i == 0 {
            // 第一个放不下：把名字截短到刚好放得下。
            let extra = need - width(&truncate(&target.label, TARGET_MAX));
            let avail = room.saturating_sub(reserve + extra);
            if avail >= TARGET_MIN {
                let parts = target_parts(i, target, truncate(&target.label, avail));
                used += parts_width(&parts);
                left.extend(parts);
                shown += 1;
            }
        }
        break;
    }
    if shown < n && used + parts_width(&more_parts(n - shown)) <= room {
        left.extend(more_parts(n - shown));
    }
    (left, hint)
}
