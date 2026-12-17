//! `/schedule` 面板的画面数据：范围页签、定时项 / 运行记录各行、按键说明。
//! 规则描述用宿主给的 `rule_summary {key, params}`：键的最后一段对上 `tui:schedule.rule.*`，
//! 单次的 `at_ms` 换成本地时刻，每周的星期号换成星期名。

use serde_json::Value;

use super::form::{confirm_hints, error_banner, item_row, tail_hints};
use super::schedule::{
    SchedulePanel, ScheduleView, STATUS, STATUS_ACTIVE, STATUS_PAUSED, TITLE, UNREAD,
};
use super::sync_rows::SEP;
use super::{label_or_raw, s, Row, View};
use crate::i18n::{t, tf};
use crate::theme::{Glyphs, Tone};

/// 时刻怎么显示（本地时区）。
const TIME_FORMAT: &str = "%m-%d %H:%M";
/// 规则描述的语言键前缀；宿主键的最后一段接在后面。
const RULE_PREFIX: &str = "tui:schedule.rule.";
const RULE_UNKNOWN: &str = "tui:schedule.rule.unknown";
/// `rule_summary` 的字段与参数名（同宿主 `task_sched/thread/vocab.rs`）。
const RULE_SUMMARY: &str = "rule_summary";
const RULE_KEY: &str = "key";
const RULE_PARAMS: &str = "params";
const PARAM_AT_MS: &str = "at_ms";
const PARAM_AT: &str = "at";
const PARAM_DAYS: &str = "days";
/// 星期号之间的分隔（宿主 `EXPR_LIST_SEPARATOR`）；语言包里星期名之间用 `|` 分开。
const DAYS_SEP: char = ',';
const WEEKDAY_NAMES_SEP: char = '|';
/// 定时项 / 运行记录的其余字段。
const NEXT_DUE_AT: &str = "next_due_at";
const RUN_COUNT: &str = "run_count";
const LAST_RUN_STATUS: &str = "last_run_status";
const TITLE_SNAPSHOT: &str = "title_snapshot";
const DUE_AT: &str = "due_at";
const ERROR_CODE: &str = "error_code";
const STATUS_PREFIX: &str = "tui:schedule.status.";
const RUN_STATUS_PREFIX: &str = "tui:schedule.runStatus.";

/// 毫秒 / 秒时间戳 → `11-30 09:00`；认不出时空串。
pub fn when(value: &Value) -> String {
    crate::clock::parse(value)
        .map(|at| at.format(TIME_FORMAT).to_string())
        .unwrap_or_default()
}

/// ISO 星期号（1 = 周一）列表 → 当前语言的星期名。
fn weekdays(days: &str) -> String {
    let names = t("tui:schedule.weekdays");
    let names: Vec<&str> = names.split(WEEKDAY_NAMES_SEP).collect();
    days.split(DAYS_SEP)
        .filter_map(|day| day.trim().parse::<usize>().ok())
        .filter_map(|day| names.get(day.checked_sub(1)?).copied())
        .collect::<Vec<_>>()
        .join(&t("tui:schedule.weekdaySep"))
}

/// 规则描述（「每天 09:00」）；宿主给的键不认识时写「规则无法识别」。
pub fn rule_text(summary: &Value) -> String {
    let key = s(summary, RULE_KEY);
    let Some(kind) = key.rsplit('.').next().filter(|kind| !kind.is_empty()) else {
        return t(RULE_UNKNOWN);
    };
    let params: Vec<(String, String)> = summary[RULE_PARAMS]
        .as_object()
        .map(|map| {
            map.iter()
                .map(|(name, value)| {
                    let raw = value
                        .as_str()
                        .map_or_else(|| value.to_string(), str::to_owned);
                    match name.as_str() {
                        PARAM_AT_MS => (PARAM_AT.to_owned(), when(&Value::from(raw))),
                        PARAM_DAYS => (name.clone(), weekdays(&raw)),
                        _ => (name.clone(), raw),
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let refs: Vec<(&str, &str)> = params
        .iter()
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    let rule_key = format!("{RULE_PREFIX}{kind}");
    match tf(&rule_key, &refs) {
        text if text == rule_key => t(RULE_UNKNOWN),
        text => text,
    }
}

fn titled(value: &Value, field: &str) -> String {
    match s(value, field) {
        "" => t("tui:schedule.untitled"),
        title => title.to_owned(),
    }
}

/// 定时项一行：标题；规则、下次运行或状态、跑过几次、上次结果。
fn schedule_row(item: &Value) -> Row {
    let status = s(item, STATUS);
    let mut parts = vec![rule_text(&item[RULE_SUMMARY])];
    let next = when(&item[NEXT_DUE_AT]);
    if status == STATUS_ACTIVE && !next.is_empty() {
        parts.push(tf("tui:schedule.next", &[("time", &next)]));
    } else if status != STATUS_ACTIVE {
        parts.push(label_or_raw(STATUS_PREFIX, status));
    }
    let runs = item[RUN_COUNT].as_i64().unwrap_or(0);
    if runs > 0 {
        parts.push(tf("tui:schedule.runCount", &[("n", &runs.to_string())]));
    }
    if let Some(last) = item[LAST_RUN_STATUS].as_str() {
        parts.push(label_or_raw(RUN_STATUS_PREFIX, last));
    }
    let tone = match status {
        STATUS_ACTIVE => Tone::Strong,
        STATUS_PAUSED => Tone::Muted,
        _ => Tone::Subtle,
    };
    Row::item(titled(item, TITLE), parts.join(SEP), tone)
}

/// 运行记录一行：当时的标题；结果、到期时刻、错误码、未读。
fn run_row(run: &Value) -> Row {
    let mut parts = vec![
        label_or_raw(RUN_STATUS_PREFIX, s(run, STATUS)),
        when(&run[DUE_AT]),
    ];
    if let Some(code) = run[ERROR_CODE].as_str() {
        parts.push(code.to_owned());
    }
    let unread = run[UNREAD].as_bool() == Some(true);
    if unread {
        parts.push(t("tui:schedule.unread"));
    }
    let tone = if unread { Tone::Accent } else { Tone::Muted };
    parts.retain(|part| !part.is_empty());
    Row::item(titled(run, TITLE_SNAPSHOT), parts.join(SEP), tone)
}

impl SchedulePanel {
    pub fn view(&self, g: &Glyphs) -> View {
        let (tabs, rows, empty) = match self.view {
            ScheduleView::List => {
                let mut tabs = Vec::new();
                if self.thread_id.is_some() {
                    tabs.push((t("tui:schedule.scopeThread"), !self.all));
                }
                tabs.push((t("tui:schedule.scopeAll"), self.all));
                let rows: Vec<Row> = self.items.iter().map(schedule_row).collect();
                (tabs, rows, t("tui:schedule.empty"))
            }
            ScheduleView::Runs => {
                let unread = self.unread_total.to_string();
                let tab = tf("tui:schedule.runs", &[("n", &unread)]);
                let rows: Vec<Row> = self.runs.iter().map(run_row).collect();
                (vec![(tab, true)], rows, t("tui:schedule.runsEmpty"))
            }
        };
        let mut footer = self
            .confirm
            .as_ref()
            .map(|pending| pending.footer())
            .unwrap_or_default();
        if self.view == ScheduleView::Runs && self.next_before.is_some() {
            footer.push((t("tui:schedule.more"), Tone::Subtle));
        }
        let cursor = item_row(&rows, self.cursor);
        View {
            title: t("tui:schedule.title"),
            tabs,
            banner: error_banner(&self.error),
            rows,
            cursor,
            empty,
            footer,
            hints: self.hints(g.arrows_ud),
        }
    }

    fn hints(&self, arrows: &str) -> Vec<(String, String)> {
        if self.confirm.is_some() {
            return confirm_hints();
        }
        let keys: &[(&str, &str)] = match self.view {
            ScheduleView::List => &[
                ("P", "tui:schedule.hint.pause"),
                ("C", "tui:schedule.hint.cancel"),
                ("D", "tui:schedule.hint.delete"),
                ("L", "tui:schedule.hint.runs"),
            ],
            ScheduleView::Runs => &[
                ("Enter", "tui:schedule.hint.markRead"),
                ("A", "tui:schedule.hint.markAllRead"),
                ("N", "tui:schedule.hint.older"),
                ("L", "tui:schedule.hint.list"),
            ],
        };
        let mut out = vec![(arrows.to_owned(), "tui:common.keys.select".to_owned())];
        if self.view == ScheduleView::List && self.thread_id.is_some() {
            out.push(("Tab".to_owned(), "tui:schedule.hint.scope".to_owned()));
        }
        out.extend(keys.iter().map(|(k, d)| ((*k).to_owned(), (*d).to_owned())));
        out.extend(tail_hints());
        out
    }
}
