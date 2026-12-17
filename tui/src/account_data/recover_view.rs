//! `/recover` 的画法：来源行、合并范围、计划摘要、各域的合并结果和底部提示。

use serde_json::Value;

use super::count;
use super::recover::{checkpoints, RecoverPanel, Stage};
use crate::i18n::{t, tf};
use crate::protocol::account_data::{fields, reply, values};
use crate::sync_panels::form::{confirm_hints, error_banner, item_row, tail_hints};
use crate::sync_panels::{label_or_raw, s, Row, View};
use crate::theme::{Glyphs, Tone};

/// 计划哈希只显示前几位（和图形版对照用）。
const HASH_SHOWN: usize = 12;
/// 合并范围、域名的语言键前缀（宿主多了新取值时照原样显示）。
const OPTION_PREFIX: &str = "tui:dataRecovery.option.";
const OPTION_NOTE_PREFIX: &str = "tui:dataRecovery.optionNote.";
const DOMAIN_PREFIX: &str = "tui:dataRecovery.domain.";

impl RecoverPanel {
    pub fn view(&self, g: &Glyphs) -> View {
        let (rows, empty) = match &self.stage {
            Stage::Sources => (
                self.sources.iter().map(source_row).collect(),
                t("tui:dataRecovery.empty"),
            ),
            Stage::Options(source) => (self.option_rows(*source, g), String::new()),
            Stage::Plan(source, session) => (self.plan_rows(*source, session), String::new()),
            Stage::Done(session) => (
                checkpoints(session).iter().map(result_row).collect(),
                t("tui:dataRecovery.nothingMerged"),
            ),
        };
        let footer = if self.confirming {
            vec![
                (t("tui:dataRecovery.confirmMerge"), Tone::Warning),
                (t("tui:syncPanels.confirmHint"), Tone::Subtle),
            ]
        } else {
            Vec::new()
        };
        let cursor = match self.stage {
            Stage::Plan(..) => None,
            _ => item_row(&rows, self.cursor),
        };
        View {
            title: t("tui:dataRecovery.title"),
            tabs: Vec::new(),
            banner: error_banner(&self.error).or_else(|| Some(self.notice())),
            rows,
            cursor,
            empty,
            footer,
            hints: self.hints(),
        }
    }

    /// 没出错时列表上方的那句说明。
    fn notice(&self) -> (String, Tone) {
        match &self.stage {
            Stage::Sources => (t("tui:dataRecovery.scope"), Tone::Muted),
            Stage::Options(_) => (t("tui:dataRecovery.optionsNotice"), Tone::Muted),
            Stage::Plan(..) => (t("tui:dataRecovery.planNotice"), Tone::Warning),
            Stage::Done(session) if s(session, reply::STATE) == values::STATE_COMPLETED => {
                (t("tui:dataRecovery.done"), Tone::Success)
            }
            Stage::Done(_) => (t("tui:dataRecovery.unfinished"), Tone::Warning),
        }
    }

    fn option_rows(&self, source: usize, g: &Glyphs) -> Vec<Row> {
        let mut rows = vec![Row::heading(self.source_title(source))];
        for (name, on) in fields::OPTION_FIELDS.iter().zip(self.options) {
            let mark = if on { g.check_on } else { g.check_off };
            let label = label_or_raw(OPTION_PREFIX, name);
            let note = label_or_raw(OPTION_NOTE_PREFIX, name);
            rows.push(Row::item(format!("{mark} {label}"), note, Tone::Strong));
        }
        rows
    }

    fn plan_rows(&self, source: usize, session: &Value) -> Vec<Row> {
        let mut rows = vec![Row::heading(self.source_title(source))];
        let scope: Vec<String> = fields::OPTION_FIELDS
            .iter()
            .zip(self.options)
            .filter(|(_, on)| *on)
            .map(|(name, _)| label_or_raw(OPTION_PREFIX, name))
            .collect();
        rows.push(Row::item(
            t("tui:dataRecovery.plan.scope"),
            scope.join(" · "),
            Tone::Strong,
        ));
        let hash: String = s(session, reply::PLAN_HASH)
            .chars()
            .take(HASH_SHOWN)
            .collect();
        rows.push(Row::item(
            t("tui:dataRecovery.plan.hash"),
            hash,
            Tone::Muted,
        ));
        // 上次执行没做完时，各域留下的出错说明。
        for checkpoint in checkpoints(session) {
            let error = s(&checkpoint, reply::ERROR);
            if !error.is_empty() {
                let domain = label_or_raw(DOMAIN_PREFIX, s(&checkpoint, reply::DOMAIN));
                rows.push(Row::item(domain, error, Tone::Danger));
            }
        }
        rows
    }

    /// 来源的标题：谁的目录、在哪。
    fn source_title(&self, source: usize) -> String {
        let Some(item) = self.source(source) else {
            return String::new();
        };
        format!("{} · {}", owner(item), s(item, reply::ROOT))
    }

    fn hints(&self) -> Vec<(String, String)> {
        if self.confirming {
            return confirm_hints();
        }
        let keys: &[(&str, &str)] = match self.stage {
            Stage::Sources => &[("Enter", "tui:dataRecovery.hint.pick")],
            Stage::Options(_) => &[
                ("Space", "tui:syncPanels.hint.toggle"),
                ("Enter", "tui:dataRecovery.hint.inspect"),
                ("Esc", "tui:dataRecovery.hint.back"),
            ],
            Stage::Plan(..) => &[
                ("Enter", "tui:dataRecovery.hint.merge"),
                ("Esc", "tui:dataRecovery.hint.back"),
            ],
            Stage::Done(_) => &[],
        };
        let mut out: Vec<(String, String)> = keys
            .iter()
            .map(|(k, d)| ((*k).to_owned(), (*d).to_owned()))
            .collect();
        if matches!(self.stage, Stage::Sources | Stage::Done(_)) {
            out.extend(tail_hints());
        }
        out
    }
}

/// 目录的主人：登录名，没有就后端账号 ID，都没有说「未知」。
fn owner(source: &Value) -> String {
    [reply::OWNER_USERNAME, reply::BACKEND_USER_ID]
        .iter()
        .map(|key| s(source, key).trim())
        .find(|name| !name.is_empty())
        .map_or_else(|| t("tui:dataRecovery.unknownOwner"), str::to_owned)
}

fn source_row(source: &Value) -> Row {
    let left = format!("{} · {}", owner(source), s(source, reply::ROOT));
    if source[reply::SCHEMA_TOO_NEW].as_bool() == Some(true) {
        return Row::item(left, t("tui:dataRecovery.schemaTooNewShort"), Tone::Warning);
    }
    let conversations = count(source, reply::CONVERSATION_COUNT);
    let skills = count(source, reply::SKILL_COUNT);
    let tasks = count(source, reply::TASK_COUNT);
    let right = tf(
        "tui:dataRecovery.stats",
        &[
            ("conversations", &conversations),
            ("skills", &skills),
            ("tasks", &tasks),
        ],
    );
    Row::item(left, right, Tone::Strong)
}

/// 一个域的合并结果：五项计数；出错时换成出错说明。
fn result_row(checkpoint: &Value) -> Row {
    let domain = label_or_raw(DOMAIN_PREFIX, s(checkpoint, reply::DOMAIN));
    let error = s(checkpoint, reply::ERROR);
    if !error.is_empty() {
        return Row::item(domain, error, Tone::Danger);
    }
    let counter = &checkpoint[reply::COUNTER];
    let counts: Vec<String> = reply::COUNTER_FIELDS
        .iter()
        .map(|name| count(counter, name))
        .collect();
    let params: Vec<(&str, &str)> = reply::COUNTER_FIELDS
        .iter()
        .copied()
        .zip(counts.iter().map(String::as_str))
        .collect();
    Row::item(
        domain,
        tf("tui:dataRecovery.counter", &params),
        Tone::Strong,
    )
}
