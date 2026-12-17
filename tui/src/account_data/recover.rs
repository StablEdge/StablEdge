//! `/recover`：本机属于当前账号的旧数据目录 → 选合并范围 → 检查出计划 → 再按一次确认键才批准并执行。
//! 同图形版「设置 › 数据找回」：只列本人目录（宿主扫描只返回这部分）；源库比当前应用新的不能合并。
//! 执行失败（收尾可重试）时留在计划页，再确认一次就续跑；计划过期回到选范围，重新检查。

use crossterm::event::KeyCode;
use serde_json::{json, Map, Value};

use super::{Action, After, Call};
use crate::i18n::t;
use crate::msg::RemoteError;
use crate::protocol::account_data::{codes, fields, methods, reply, values};
use crate::sync_panels::form::{Pending, PendingStep};
use crate::sync_panels::{s, step};

/// 面板走到哪一步。
pub(super) enum Stage {
    /// 来源列表。
    Sources,
    /// 选合并范围：第几个来源。
    Options(usize),
    /// 看计划、等确认：第几个来源、检查（或批准）回来的会话。
    Plan(usize, Value),
    /// 做完了：执行回来的会话。
    Done(Value),
}

pub struct RecoverPanel {
    pub(super) stage: Stage,
    pub(super) sources: Vec<Value>,
    /// 合并范围，顺序同 [`fields::OPTION_FIELDS`]；默认四项全开（同图形版）。
    pub(super) options: [bool; 4],
    pub(super) cursor: usize,
    pub(super) error: Option<String>,
    /// 计划页按过一次确认键，等第二下。
    pub(super) confirming: bool,
}

impl Default for RecoverPanel {
    fn default() -> Self {
        Self {
            stage: Stage::Sources,
            sources: Vec::new(),
            options: [true; 4],
            cursor: 0,
            error: None,
            confirming: false,
        }
    }
}

fn call(method: &'static str, params: Value) -> Call {
    Call { method, params }
}

/// 执行（或续跑）这份已批准的计划：破坏性写，带 `confirm: true`。
fn apply_call(session: &Value) -> Call {
    call(
        methods::RECOVERY_APPLY,
        json!({
            fields::ID: s(session, reply::SESSION_ID),
            fields::PLAN_HASH: s(session, reply::PLAN_HASH),
            fields::CONFIRM: true,
        }),
    )
}

impl RecoverPanel {
    /// 回到来源列表、重新扫描。
    pub fn reload(&mut self) -> Call {
        self.stage = Stage::Sources;
        self.cursor = 0;
        self.error = None;
        self.confirming = false;
        call(methods::RECOVERY_SCAN, json!({}))
    }

    /// 第几个来源（`RecoverySource`）。
    pub(super) fn source(&self, index: usize) -> Option<&Value> {
        self.sources.get(index)
    }

    fn len(&self) -> usize {
        match &self.stage {
            Stage::Sources => self.sources.len(),
            Stage::Options(_) => fields::OPTION_FIELDS.len(),
            Stage::Plan(..) => 0,
            Stage::Done(session) => checkpoints(session).len(),
        }
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        if self.confirming {
            return self.confirm_key(code);
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => self.back(),
            KeyCode::F(5) => Action::Call(self.reload()),
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.len(), code);
                Action::Stay
            }
            _ => match self.stage {
                Stage::Sources => self.source_key(code),
                Stage::Options(source) => self.option_key(source, code),
                Stage::Plan(..) => {
                    if matches!(code, KeyCode::Enter | KeyCode::Char('y' | 'Y')) {
                        self.confirming = true;
                    }
                    Action::Stay
                }
                Stage::Done(_) => Action::Stay,
            },
        }
    }

    /// Esc：退一步；在来源列表和结果页就关面板。
    fn back(&mut self) -> Action {
        self.error = None;
        match self.stage {
            Stage::Sources | Stage::Done(_) => return Action::Close,
            Stage::Options(source) => {
                self.stage = Stage::Sources;
                self.cursor = source;
            }
            Stage::Plan(source, _) => {
                self.stage = Stage::Options(source);
                self.cursor = 0;
            }
        }
        Action::Stay
    }

    fn source_key(&mut self, code: KeyCode) -> Action {
        if code != KeyCode::Enter {
            return Action::Stay;
        }
        let Some(source) = self.source(self.cursor) else {
            return Action::Stay;
        };
        if source[reply::SCHEMA_TOO_NEW].as_bool() == Some(true) {
            self.error = Some(t("tui:dataRecovery.schemaTooNew"));
            return Action::Stay;
        }
        self.error = None;
        self.stage = Stage::Options(self.cursor);
        self.cursor = 0;
        Action::Stay
    }

    fn option_key(&mut self, source: usize, code: KeyCode) -> Action {
        match code {
            KeyCode::Char(' ') => {
                if let Some(on) = self.options.get_mut(self.cursor) {
                    *on = !*on;
                }
                Action::Stay
            }
            KeyCode::Enter if !self.options.contains(&true) => {
                self.error = Some(t("tui:dataRecovery.nothingSelected"));
                Action::Stay
            }
            KeyCode::Enter => {
                let root = self.source(source).map(|item| s(item, reply::ROOT));
                let options: Map<String, Value> = fields::OPTION_FIELDS
                    .iter()
                    .zip(self.options)
                    .map(|(name, on)| ((*name).to_owned(), Value::Bool(on)))
                    .collect();
                let params =
                    json!({ fields::ID: root.unwrap_or_default(), fields::OPTIONS: options });
                self.error = None;
                Action::Call(call(methods::RECOVERY_INSPECT, params))
            }
            _ => Action::Stay,
        }
    }

    /// 计划页的第二下：确认就批准（还没批准时）或直接执行（批准过、上次执行没做完）。
    fn confirm_key(&mut self, code: KeyCode) -> Action {
        match Pending::key(code) {
            PendingStep::Stay => return Action::Stay,
            PendingStep::Cancel => {
                self.confirming = false;
                return Action::Stay;
            }
            PendingStep::Confirm => self.confirming = false,
        }
        let Stage::Plan(_, session) = &self.stage else {
            return Action::Stay;
        };
        let next = if s(session, reply::STATE) == values::STATE_INSPECT {
            call(
                methods::RECOVERY_APPROVE,
                json!({
                    fields::ID: s(session, reply::SESSION_ID),
                    fields::PLAN_HASH: s(session, reply::PLAN_HASH),
                }),
            )
        } else {
            apply_call(session)
        };
        self.error = None;
        Action::Call(next)
    }

    /// 调用成功：扫描结果进列表、检查结果进计划页、批准完接着执行、执行完进结果页。
    pub fn accept(&mut self, method: &str, result: &Value) -> After {
        match method {
            methods::RECOVERY_SCAN => {
                self.sources = result.as_array().cloned().unwrap_or_default();
                self.cursor = self.cursor.min(self.sources.len().saturating_sub(1));
            }
            methods::RECOVERY_INSPECT => {
                if let Stage::Options(source) = self.stage {
                    self.stage = Stage::Plan(source, result.clone());
                }
            }
            methods::RECOVERY_APPROVE => {
                if let Stage::Plan(_, session) = &mut self.stage {
                    *session = result.clone();
                }
                return After::Call(apply_call(result));
            }
            methods::RECOVERY_APPLY => {
                self.stage = Stage::Done(result.clone());
                self.cursor = 0;
                return After::Notice(t("tui:dataRecovery.done"));
            }
            _ => {}
        }
        After::Nothing
    }

    /// 调用失败：说明写在顶上；计划过期就回到选范围，重新检查。
    pub fn fail(&mut self, error: &RemoteError) -> Option<Call> {
        self.error = Some(error.to_string());
        if error.code == codes::RECOVERY_PLAN_STALE {
            if let Stage::Plan(source, _) = self.stage {
                self.stage = Stage::Options(source);
                self.cursor = 0;
            }
        }
        None
    }
}

/// 会话里各域的进度（`checkpoints`）。
pub(super) fn checkpoints(session: &Value) -> Vec<Value> {
    session[reply::CHECKPOINTS]
        .as_array()
        .cloned()
        .unwrap_or_default()
}
