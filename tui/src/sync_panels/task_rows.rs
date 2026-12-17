//! `/tasks` 面板的画面数据：任务 / 运行记录 / 节点与日志各行、按键说明，以及运行记录文案的翻译。
//!
//! 宿主写进运行记录的 `summary`、节点 `summary`、日志 `message` 是 JSON 串
//! `{"textKey","params"?,"code"?}`，键在图形版的 `tasks` 命名空间（规则同
//! `src/features/task/observability/runText.ts`）：`nodeType` 参数另给翻好的 `label`；以 `Key`
//! 结尾的参数先翻译再去掉后缀；同形状的参数值递归翻译；带 `code` 时显示成 `[code] 文案`。
//! 不是这个形状（前端引擎写的成句文本、旧记录）原样显示。

use serde_json::{Map, Value};

use super::form::{error_banner, item_row};
use super::schedule_rows::when;
use super::sync_rows::SEP;
use super::tasks::{TasksPanel, TasksView};
use super::{label_or_raw, s, Row, View};
use crate::i18n::{t, tf};
use crate::protocol::tasks::{fields as f, record as r};
use crate::theme::{Glyphs, Tone};

/// 运行记录文案所在的命名空间（键里没带命名空间时补上）。
const RUN_TEXT_NS: &str = "tasks";
const NS_SEPARATOR: char = ':';
const JSON_OBJECT_OPEN: char = '{';
const TEXT_KEY: &str = "textKey";
const PARAMS: &str = "params";
const CODE: &str = "code";
const NODE_TYPE_PARAM: &str = "nodeType";
const LABEL_PARAM: &str = "label";
const KEY_PARAM_SUFFIX: &str = "Key";
/// 状态、触发方式、节点类型的显示名（图形版 `tasks` 命名空间）。
const STATUS_PREFIX: &str = "tasks:status.";
const TRIGGER_PREFIX: &str = "tasks:trigger.";
const NODE_PREFIX: &str = "tasks:node.";
/// 运行状态取值（同宿主 `TaskRunStatus`）。
const STATUS_RUNNING: &str = "running";
const STATUS_QUEUED: &str = "queued";
const STATUS_SUCCEEDED: &str = "succeeded";
const STATUS_FAILED: &str = "failed";
const STATUS_TIMEOUT: &str = "timeout";
/// 日志级别取值。
const LEVEL_ERROR: &str = "error";
const LEVEL_WARN: &str = "warn";
/// 日志时刻（本地时区）。
const LOG_TIME_FORMAT: &str = "%H:%M:%S";
const MS_PER_SECOND: f64 = 1000.0;

fn ns_key(key: &str) -> String {
    if key.contains(NS_SEPARATOR) {
        key.to_owned()
    } else {
        format!("{RUN_TEXT_NS}{NS_SEPARATOR}{key}")
    }
}

fn is_run_text(value: &Value) -> bool {
    let Some(map) = value.as_object() else {
        return false;
    };
    let keyed = map
        .get(TEXT_KEY)
        .and_then(Value::as_str)
        .is_some_and(|key| !key.is_empty());
    keyed
        && matches!(map.get(PARAMS), None | Some(Value::Object(_)))
        && matches!(map.get(CODE), None | Some(Value::String(_)))
}

fn translate_params(params: &Map<String, Value>) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for (name, value) in params {
        let keyed = name.len() > KEY_PARAM_SUFFIX.len() && name.ends_with(KEY_PARAM_SUFFIX);
        match value {
            Value::String(text) if name == NODE_TYPE_PARAM => {
                out.push((name.clone(), text.clone()));
                out.push((LABEL_PARAM.to_owned(), label_or_raw(NODE_PREFIX, text)));
            }
            Value::String(text) if keyed => {
                let base = name.strip_suffix(KEY_PARAM_SUFFIX).unwrap_or(name);
                out.push((base.to_owned(), t(&ns_key(text))));
            }
            Value::String(text) => out.push((name.clone(), text.clone())),
            value if is_run_text(value) => out.push((name.clone(), translate(value))),
            other => out.push((name.clone(), other.to_string())),
        }
    }
    out
}

fn translate(value: &Value) -> String {
    let params = value
        .get(PARAMS)
        .and_then(Value::as_object)
        .map(translate_params)
        .unwrap_or_default();
    let refs: Vec<(&str, &str)> = params
        .iter()
        .map(|(name, text)| (name.as_str(), text.as_str()))
        .collect();
    let text = tf(&ns_key(s(value, TEXT_KEY)), &refs);
    match value.get(CODE).and_then(Value::as_str) {
        Some(code) if !code.is_empty() => format!("[{code}] {text}"),
        _ => text,
    }
}

/// 翻译一段运行记录文案；不是带键形状时原样返回。
pub fn run_text(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.starts_with(JSON_OBJECT_OPEN) {
        return raw.to_owned();
    }
    match serde_json::from_str::<Value>(trimmed) {
        Ok(value) if is_run_text(&value) => translate(&value),
        _ => raw.to_owned(),
    }
}

fn status_tone(status: &str) -> Tone {
    match status {
        STATUS_RUNNING | STATUS_QUEUED => Tone::Accent,
        STATUS_SUCCEEDED => Tone::Success,
        STATUS_FAILED | STATUS_TIMEOUT => Tone::Danger,
        _ => Tone::Muted,
    }
}

fn untitled(name: &str) -> String {
    match name {
        "" => t("tui:tasks.untitled"),
        name => name.to_owned(),
    }
}

/// 任务一行：名字；在跑、停用或下次运行时刻。
fn task_row(panel: &TasksPanel, item: &Value) -> Row {
    let id = s(item, r::ID);
    let enabled = item[r::ENABLED].as_bool() != Some(false);
    let running = panel.active_run(id).is_some();
    let next = when(&item[r::NEXT_DUE_AT]);
    let mut parts = Vec::new();
    if running {
        parts.push(label_or_raw(STATUS_PREFIX, STATUS_RUNNING));
    }
    if !enabled {
        parts.push(t("tui:tasks.disabled"));
    } else if !next.is_empty() {
        parts.push(tf("tui:tasks.next", &[("time", &next)]));
    }
    let tone = match (running, enabled) {
        (true, _) => Tone::Accent,
        (false, true) => Tone::Strong,
        (false, false) => Tone::Muted,
    };
    Row::item(untitled(s(item, r::NAME)), parts.join(SEP), tone)
}

/// 毫秒 → 「1.2 秒」。
fn duration(value: &Value) -> Option<String> {
    let ms = value.as_f64()?;
    let seconds = format!("{:.1}", ms / MS_PER_SECOND);
    Some(tf("tui:tasks.duration", &[("seconds", &seconds)]))
}

/// 运行记录一行：开始时刻；结果、触发方式、耗时。
fn run_row(run: &Value) -> Row {
    let status = s(run, r::STATUS);
    let mut parts = vec![
        label_or_raw(STATUS_PREFIX, status),
        label_or_raw(TRIGGER_PREFIX, s(run, r::TRIGGER)),
    ];
    parts.extend(duration(&run[r::DURATION_MS]));
    parts.retain(|part| !part.is_empty());
    Row::item(
        when(&run[r::STARTED_AT]),
        parts.join(SEP),
        status_tone(status),
    )
}

/// 节点一行：节点类型的显示名和 id；状态、这一步的说明。
fn node_row(node: &Value) -> Row {
    let status = s(node, r::STATUS);
    let label = label_or_raw(NODE_PREFIX, s(node, r::NODE_TYPE));
    let mut parts = vec![
        label_or_raw(STATUS_PREFIX, status),
        run_text(s(node, r::SUMMARY)),
    ];
    parts.retain(|part| !part.is_empty());
    let left = format!("{label} {}", s(node, r::NODE_ID));
    Row::item(left, parts.join(SEP), status_tone(status))
}

/// 日志各行：说明；时刻、级别、节点。`logs` 被截断解析不了时整段原样一行。
fn log_rows(logs: &str) -> Vec<Row> {
    let Ok(entries) = serde_json::from_str::<Vec<Value>>(logs) else {
        return vec![Row::item(logs, "", Tone::Muted)];
    };
    entries
        .iter()
        .map(|entry| {
            let level = s(entry, r::LEVEL);
            let time = crate::clock::parse(&entry[r::TIMESTAMP])
                .map(|at| at.format(LOG_TIME_FORMAT).to_string())
                .unwrap_or_default();
            let mut parts = vec![time, level.to_owned(), s(entry, r::NODE_ID).to_owned()];
            parts.retain(|part| !part.is_empty());
            let tone = match level {
                LEVEL_ERROR => Tone::Danger,
                LEVEL_WARN => Tone::Warning,
                _ => Tone::Muted,
            };
            Row::item(run_text(s(entry, r::MESSAGE)), parts.join(SEP), tone)
        })
        .collect()
}

/// 一次运行的详情：结果与总说明、各节点、日志（小标题分开）。
fn detail_rows(run: &Value) -> Vec<Row> {
    let mut head = vec![label_or_raw(STATUS_PREFIX, s(run, r::STATUS))];
    head.push(run_text(s(run, r::SUMMARY)));
    head.retain(|part| !part.is_empty());
    let mut rows = vec![Row::heading(head.join(SEP))];
    let nodes = run[r::NODE_RUNS]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if !nodes.is_empty() {
        rows.push(Row::heading(t("tui:tasks.nodes")));
        rows.extend(nodes.iter().map(node_row));
    }
    let logs = s(run, r::LOGS);
    if !logs.is_empty() {
        rows.push(Row::heading(t("tui:tasks.logs")));
        rows.extend(log_rows(logs));
    }
    rows
}

/// 详情里能停光标的行数。
pub fn detail_len(run: &Value) -> usize {
    detail_rows(run).iter().filter(|row| !row.heading).count()
}

impl TasksPanel {
    pub fn view(&self, g: &Glyphs) -> View {
        let task_name = self
            .task
            .as_ref()
            .map(|(_, name)| untitled(name))
            .unwrap_or_default();
        let (tabs, rows, empty) = match self.view {
            TasksView::List => {
                let rows: Vec<Row> = self.tasks.iter().map(|item| task_row(self, item)).collect();
                (Vec::new(), rows, t("tui:tasks.empty"))
            }
            TasksView::Runs => {
                let rows: Vec<Row> = self.runs.iter().map(run_row).collect();
                (vec![(task_name, true)], rows, t("tui:tasks.runsEmpty"))
            }
            TasksView::Logs => {
                let rows = self.run.as_ref().map(detail_rows).unwrap_or_default();
                (vec![(task_name, true)], rows, t("tui:tasks.logsEmpty"))
            }
        };
        let footer = match self.view {
            TasksView::Runs => self.active_footer(),
            _ => Vec::new(),
        };
        let cursor = item_row(&rows, self.cursor);
        View {
            title: t("tasks:title"),
            tabs,
            banner: error_banner(&self.error),
            rows,
            cursor,
            empty,
            footer,
            hints: self.hints(g.arrows_ud),
        }
    }

    /// 运行记录页底下：这个任务正在宿主任务引擎里跑的那次。
    fn active_footer(&self) -> Vec<(String, Tone)> {
        let task_id = self.task_id();
        self.active
            .iter()
            .filter(|run| s(run, f::TASK_ID) == task_id)
            .map(|run| {
                let time = when(&run[f::STARTED_AT]);
                (tf("tui:tasks.active", &[("time", &time)]), Tone::Accent)
            })
            .collect()
    }

    fn hints(&self, arrows: &str) -> Vec<(String, String)> {
        let keys: &[(&str, &str)] = match self.view {
            TasksView::List => &[
                ("Enter", "tui:tasks.hint.runs"),
                ("R", "tui:tasks.hint.run"),
                ("C", "tui:tasks.hint.cancel"),
                ("F5", "tui:syncPanels.hint.reload"),
                ("Esc", "tui:common.keys.close"),
            ],
            TasksView::Runs => &[
                ("Enter / L", "tui:tasks.hint.logs"),
                ("R", "tui:tasks.hint.run"),
                ("C", "tui:tasks.hint.cancel"),
                ("F5", "tui:syncPanels.hint.reload"),
                ("Esc", "tui:tasks.hint.back"),
                ("Q", "tui:common.keys.close"),
            ],
            TasksView::Logs => &[
                ("F5", "tui:syncPanels.hint.reload"),
                ("Esc / L", "tui:tasks.hint.back"),
                ("Q", "tui:common.keys.close"),
            ],
        };
        let mut out = vec![(arrows.to_owned(), "tui:common.keys.select".to_owned())];
        out.extend(keys.iter().map(|(k, d)| ((*k).to_owned(), (*d).to_owned())));
        out
    }
}
