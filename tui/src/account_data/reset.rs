//! `/reset-data`：删掉当前账号在本机的数据（同图形版「设置 › 存储 › 重置当前账号数据」，只有纯终端
//! 宿主接）。先预览要删哪些、保留哪些；Enter 打开输入框，照着输入确认短语（当前账号名）才发
//! `account.reset_data.run`（带 `confirm: true`）。成功后宿主停在维护状态，面板提示重启宿主。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::{count, Action, After, Call};
use crate::i18n::{t, tf};
use crate::msg::RemoteError;
use crate::protocol::account_data::{codes, fields, methods, reply};
use crate::sync_panels::form::{error_banner, form_hints, item_row, tail_hints, Form, FormStep};
use crate::sync_panels::{s, step, Row, View};
use crate::theme::{Glyphs, Tone};

#[derive(Default)]
pub struct ResetPanel {
    /// `account.reset_data.preview` 回的计划（`StorageResetPlan`）。
    pub(super) plan: Value,
    /// 要用户照着输入的确认短语。
    pub(super) phrase: String,
    /// 正在输入确认短语。
    pub(super) form: Option<Form>,
    /// 重置做完了（`StorageResetReport`）：之后只能关面板。
    pub(super) report: Option<Value>,
    pub(super) cursor: usize,
    pub(super) error: Option<String>,
}

/// 计划里的一组条目；形状不对当空。
fn array(value: &Value, key: &str) -> Vec<Value> {
    value[key].as_array().cloned().unwrap_or_default()
}

impl ResetPanel {
    /// 重新预览（F5、打开时）。
    pub fn reload(&mut self) -> Call {
        self.form = None;
        self.error = None;
        preview_call()
    }

    fn plan_hash(&self) -> &str {
        s(&self.plan, reply::PLAN_HASH)
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        if let Some(mut form) = self.form.take() {
            return match form.key(code) {
                FormStep::Stay => {
                    self.form = Some(form);
                    Action::Stay
                }
                FormStep::Cancel => Action::Stay,
                FormStep::Done(values) => self.submit(&values.concat()),
            };
        }
        if self.report.is_some() {
            return match code {
                KeyCode::Esc | KeyCode::Char('q') => Action::Close,
                _ => Action::Stay,
            };
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => Action::Close,
            KeyCode::F(5) => Action::Call(self.reload()),
            KeyCode::Up | KeyCode::Down => {
                let len = self.rows().iter().filter(|row| !row.heading).count();
                self.cursor = step(self.cursor, len, code);
                Action::Stay
            }
            KeyCode::Enter if !self.plan_hash().is_empty() => {
                self.error = None;
                let label = tf("tui:resetData.form.label", &[("phrase", &self.phrase)]);
                self.form = Some(Form::single(label, ""));
                Action::Stay
            }
            _ => Action::Stay,
        }
    }

    /// 输入完了：和确认短语一致（去掉首尾空白后逐字比）才发；宿主还会再比一次。
    fn submit(&mut self, typed: &str) -> Action {
        let typed = typed.trim();
        if typed != self.phrase {
            self.error = Some(t("tui:resetData.phraseMismatch"));
            return Action::Stay;
        }
        self.error = None;
        Action::Call(Call {
            method: methods::RESET_RUN,
            params: json!({
                fields::PLAN_HASH: self.plan_hash(),
                fields::CONFIRM_PHRASE: typed,
                fields::CONFIRM: true,
            }),
        })
    }

    pub fn accept(&mut self, method: &str, result: &Value) -> After {
        match method {
            methods::RESET_PREVIEW => {
                self.plan = result[fields::PLAN].clone();
                self.phrase = s(result, fields::CONFIRM_PHRASE).trim().to_owned();
                self.cursor = 0;
                After::Nothing
            }
            methods::RESET_RUN => {
                self.report = Some(result.clone());
                self.cursor = 0;
                After::Notice(t("tui:resetData.restartHost"))
            }
            _ => After::Nothing,
        }
    }

    /// 调用失败：说明写在顶上；计划变了就重新预览（说明留着，用户看过新计划再确认）。
    pub fn fail(&mut self, error: &RemoteError) -> Option<Call> {
        self.error = Some(error.to_string());
        (error.code == codes::RESET_PLAN_STALE).then(preview_call)
    }

    pub fn view(&self, _g: &Glyphs) -> View {
        let rows = self.rows();
        let notice = match self.report {
            Some(_) => (t("tui:resetData.restartHost"), Tone::Success),
            None => (t("tui:resetData.warning"), Tone::Warning),
        };
        View {
            title: t("tui:resetData.title"),
            tabs: Vec::new(),
            banner: error_banner(&self.error).or(Some(notice)),
            cursor: item_row(&rows, self.cursor),
            rows,
            empty: t("tui:resetData.empty"),
            footer: self.form.as_ref().map(Form::footer).unwrap_or_default(),
            hints: self.hints(),
        }
    }

    /// 预览：要删的域（本机没有的灰显）、要清的钥匙串条数、保留不动的外部目录；做完了换成结果。
    fn rows(&self) -> Vec<Row> {
        if let Some(report) = &self.report {
            return report_rows(report);
        }
        if self.plan.is_null() {
            return Vec::new();
        }
        let mut rows = vec![Row::heading(t("tui:resetData.deleteHeading"))];
        for domain in array(&self.plan, reply::DELETE_DOMAINS) {
            let (right, tone) = if domain[reply::PRESENT].as_bool() == Some(true) {
                (s(&domain, reply::LOCATION).to_owned(), Tone::Danger)
            } else {
                (t("tui:resetData.absent"), Tone::Muted)
            };
            rows.push(Row::item(s(&domain, reply::DOMAIN_ID), right, tone));
        }
        let keyring = count(&self.plan, reply::KEYRING_ITEMS_TO_CLEAR);
        rows.push(Row::item(
            tf("tui:resetData.keyring", &[("count", &keyring)]),
            "",
            Tone::Danger,
        ));
        let kept = array(&self.plan, reply::PRESERVED_EXTERNAL);
        if !kept.is_empty() {
            rows.push(Row::heading(t("tui:resetData.keepHeading")));
            for item in kept {
                rows.push(Row::item(
                    s(&item, reply::DOMAIN_ID),
                    t("tui:resetData.kept"),
                    Tone::Muted,
                ));
            }
        }
        rows
    }

    fn hints(&self) -> Vec<(String, String)> {
        if self.form.is_some() {
            return form_hints();
        }
        if self.report.is_some() {
            return vec![("Esc".to_owned(), "tui:common.keys.close".to_owned())];
        }
        let mut out = vec![("Enter".to_owned(), "tui:resetData.hint.reset".to_owned())];
        out.extend(tail_hints());
        out
    }
}

fn preview_call() -> Call {
    Call {
        method: methods::RESET_PREVIEW,
        params: json!({}),
    }
}

/// 结果：删了几个域、清了几条钥匙串。
fn report_rows(report: &Value) -> Vec<Row> {
    let deleted = array(report, reply::DELETED_DOMAIN_IDS).len().to_string();
    let keyring = count(report, reply::KEYRING_ITEMS_CLEARED);
    vec![
        Row::item(
            tf("tui:resetData.report.deleted", &[("count", &deleted)]),
            "",
            Tone::Strong,
        ),
        Row::item(
            tf("tui:resetData.report.keyring", &[("count", &keyring)]),
            "",
            Tone::Strong,
        ),
    ]
}
