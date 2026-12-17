//! 派发卡、任务操作卡在终端里确认（方案 C t1f，宿主接口见 1e5317991 的 `tui_bridge/confirm.rs`）。
//!
//! sidecar 派任务给同事、处理同事任务 / 外部审批时发提问卡（`input_kind` 为 `task_dispatch_confirm` /
//! `task_action_confirm`）。宿主列了 `question.confirm` 和这类卡的能力串时，终端不再代答拒绝：
//! 先 `question.confirm.prepare` 取宿主规整后的题面，本人看过、改过要改的字段后
//! `question.confirm`（确认 / 取消），宿主核对账号、执行、作答，一张卡只执行一次。
//!
//! 这里是卡片状态和纯函数（题面解析、`edits` 怎么拼、错误码怎么处理）；看卡、按键、提交在 [`flow`]，
//! 画在 `ui::cards::confirm_card`。转发卡（`share_confirm`，支7a）宿主列了 `question.confirm.share` 时也在这里确认
//! （编辑状态见 `share`），老宿主照旧提示到图形版。
//!
//! 登记点（me-strip [registry]）：转发卡是转给同事，只有团队版有；`share*` 几个模块和用到它们的分支
//! 跟 `feature = "me"` 关掉，导出 Me 时剥掉。

mod flow;
#[cfg(not(feature = "me"))]
mod share;
#[cfg(not(feature = "me"))]
mod share_edit;
#[cfg(not(feature = "me"))]
mod share_fields;
#[cfg(not(feature = "me"))]
mod share_flow;
#[cfg(not(feature = "me"))]
mod share_keys;
#[cfg(not(feature = "me"))]
pub mod share_view;

#[cfg(not(feature = "me"))]
use share::ShareState;

use serde_json::{json, Map, Value};

use crate::msg::RemoteError;
use crate::protocol::confirm::{codes, fields};
use crate::protocol::host_info::{self, HostInfo};

/// （`input_kind`，卡类能力串）。
const KINDS: &[(&str, &str)] = &[
    (
        "task_dispatch_confirm",
        host_info::QUESTION_CONFIRM_TASK_DISPATCH,
    ),
    (
        "task_action_confirm",
        host_info::QUESTION_CONFIRM_TASK_ACTION,
    ),
    #[cfg(not(feature = "me"))]
    ("share_confirm", host_info::QUESTION_CONFIRM_SHARE),
];
/// 派发卡里本人能改的文字字段（同宿主 `edits` 认的键）。
const DISPATCH_FIELDS: [&str; 5] = ["title", "description", "acceptance", "due_at", "priority"];
const COLLEAGUES: &str = "colleagues";
/// 任务操作卡的留言（`edits.message`；外部审批时它落在 `card.message.field`，如 `reason`）。
const MESSAGE: &str = "message";
/// 按序号编的题号前缀（题上 `id`、`question_id` 都没有时）。
const SUB_ID_PREFIX: &str = "q";

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 这道题的题号：先 `id`，没有再 `question_id`，都没有按位置编 q1、q2…（同宿主）。
pub fn sub_id(question: &Value, index: usize) -> String {
    [text(question, "id"), text(question, "question_id")]
        .into_iter()
        .find(|id| !id.is_empty())
        .map_or_else(|| format!("{SUB_ID_PREFIX}{}", index + 1), str::to_owned)
}

/// 整张卡都是宿主能执行的确认卡（混了别的题照旧走代答，自定）。
pub fn all_confirmable(host: &HostInfo, questions: &[Value]) -> bool {
    !questions.is_empty()
        && host.has(host_info::QUESTION_CONFIRM)
        && questions.iter().all(|q| {
            let kind = crate::prompts::input_kind(q);
            KINDS.iter().any(|(k, cap)| *k == kind && host.has(cap))
        })
}

/// 一个可改的栏位。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Field {
    /// `edits` 里的键；同事行是同事名字。
    pub key: String,
    pub value: String,
    pub original: String,
    /// 同事行：值是 `user_uuid`。
    pub colleague: bool,
}

pub struct ConfirmCard {
    pub question_id: String,
    pub sub_id: String,
    /// `task_dispatch` / `task_action`。
    pub kind: String,
    /// 宿主规整后的题面（`prepare` 应答的 `card`）。
    pub card: Value,
    pub fields: Vec<Field>,
    /// 光标在第几栏；等于 `fields.len()` 时在按钮行。
    pub focus: usize,
    /// 按钮行：0 确认，1 取消。
    pub choice: usize,
    /// 正在执行（自己发出的确认还没回，或宿主说 `in_flight` / `BUSY`）。
    pub busy: bool,
    /// 卡上的一行提示（红字）。
    pub error: Option<String>,
    /// 同事行被删过（`edits.colleagues` 要整份带上）。
    pub colleagues_edited: bool,
    /// 转发卡的编辑状态（这时 `fields` 为空，`focus` 指 `ShareState::slots`）。StablEdge Me 没有。
    #[cfg(not(feature = "me"))]
    pub share: Option<Box<ShareState>>,
}

/// `prepare` 的结果。
pub enum View {
    Open(Box<ConfirmCard>),
    /// 已经处理过了：作过的答。
    Resolved(String),
}

fn value_text(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// 本人改过的值按原值的类型回去：原来是数字、改后还是数字就发数字，清空发 `null`。
fn typed(original: &Value, edited: &str) -> Value {
    let edited = edited.trim();
    if edited.is_empty() && !original.is_string() {
        return Value::Null;
    }
    if original.is_number() {
        if let Ok(n) = edited.parse::<i64>() {
            return Value::from(n);
        }
    }
    Value::from(edited)
}

impl ConfirmCard {
    pub fn from_view(view: &Value) -> View {
        let state = text(view, "state");
        if state == fields::STATE_RESOLVED {
            return View::Resolved(text(view, fields::MARKER).to_owned());
        }
        let card = view.get("card").cloned().unwrap_or(Value::Null);
        let kind = text(view, "kind").to_owned();
        let mut rows = Vec::new();
        let field = |key: &str, raw: &Value, colleague: bool| Field {
            key: key.to_owned(),
            value: value_text(raw),
            original: value_text(raw),
            colleague,
        };
        if kind == fields::KIND_TASK_DISPATCH {
            for key in DISPATCH_FIELDS {
                rows.push(field(key, &card[key], false));
            }
            for c in card[COLLEAGUES].as_array().into_iter().flatten() {
                rows.push(field(text(c, "name"), &c["user_uuid"], true));
            }
        } else if kind == fields::KIND_TASK_ACTION && card[MESSAGE].is_object() {
            rows.push(field(MESSAGE, &card[MESSAGE]["text"], false));
        }
        #[cfg(not(feature = "me"))]
        let share = (kind == fields::KIND_SHARE).then(|| Box::new(ShareState::from_card(&card)));
        View::Open(Box::new(Self {
            question_id: text(view, "question_id").to_owned(),
            sub_id: text(view, "sub_id").to_owned(),
            kind,
            card,
            fields: rows,
            focus: 0,
            choice: 0,
            busy: state == fields::STATE_IN_FLIGHT,
            error: None,
            colleagues_edited: false,
            #[cfg(not(feature = "me"))]
            share,
        }))
    }

    pub fn on_buttons(&self) -> bool {
        let rows = self.fields.len();
        #[cfg(not(feature = "me"))]
        let rows = self.share.as_ref().map_or(rows, |s| s.slots().len());
        self.focus >= rows
    }

    /// 是转发卡。
    #[cfg(not(feature = "me"))]
    pub fn is_share(&self) -> bool {
        self.share.is_some()
    }

    /// StablEdge Me 没有转发卡。
    #[cfg(feature = "me")]
    pub fn is_share(&self) -> bool {
        false
    }

    pub fn is_dispatch(&self) -> bool {
        self.kind == fields::KIND_TASK_DISPATCH
    }

    /// 本人改过的字段（`question.confirm` 的 `edits`）。
    pub fn edits(&self) -> Value {
        #[cfg(not(feature = "me"))]
        if let Some(share) = &self.share {
            return share.edits();
        }
        let mut out = Map::new();
        for f in self.fields.iter().filter(|f| !f.colleague) {
            if f.value != f.original {
                let original = if f.key == MESSAGE {
                    Value::from(f.original.as_str())
                } else {
                    self.card[f.key.as_str()].clone()
                };
                out.insert(f.key.clone(), typed(&original, &f.value));
            }
        }
        let colleagues: Vec<&Field> = self.fields.iter().filter(|f| f.colleague).collect();
        if self.colleagues_edited || colleagues.iter().any(|f| f.value != f.original) {
            let list: Vec<Value> = colleagues
                .iter()
                .map(|f| json!({ "name": f.key, "user_uuid": f.value.trim() }))
                .collect();
            out.insert(COLLEAGUES.to_owned(), Value::from(list));
        }
        Value::Object(out)
    }

    /// 宿主指出的字段：光标挪过去（同事相关的挪到第一个还缺账号的同事）。
    pub fn focus_field(&mut self, field: &str) {
        #[cfg(not(feature = "me"))]
        if let Some(share) = &self.share {
            self.focus = share.focus_for(field).unwrap_or(share.slots().len());
            return;
        }
        let message_field = text(&self.card[MESSAGE], "field");
        let at = self.fields.iter().position(|f| {
            (!f.colleague && f.key == field) || (f.key == MESSAGE && message_field == field)
        });
        let at = at.or_else(|| {
            (field == COLLEAGUES)
                .then(|| {
                    self.fields
                        .iter()
                        .position(|f| f.colleague && f.value.trim().is_empty())
                })
                .flatten()
                .or_else(|| self.fields.iter().position(|f| f.colleague))
        });
        self.focus = at.unwrap_or(self.fields.len());
    }

    /// 还没对上账号的同事：光标挪到第一个。
    pub fn focus_unresolved(&mut self, names: &[String]) {
        #[cfg(not(feature = "me"))]
        if let Some(share) = &self.share {
            self.focus = share.focus_for_names(names).unwrap_or(share.slots().len());
            return;
        }
        let at = self
            .fields
            .iter()
            .position(|f| f.colleague && names.contains(&f.key) && f.value.trim().is_empty());
        self.focus = at.unwrap_or(self.fields.len());
    }

    /// 执行失败后转发卡记下错误（内容读不到时只能取消）；别的卡不用记。
    pub fn note_error(&mut self, error: &RemoteError) {
        #[cfg(not(feature = "me"))]
        if let Some(share) = self.share.as_deref_mut() {
            share.after_error(error);
        }
        #[cfg(feature = "me")]
        let _ = error;
    }

    /// 去掉光标所在的同事。
    pub fn remove_colleague(&mut self) -> bool {
        if !self.fields.get(self.focus).is_some_and(|f| f.colleague) {
            return false;
        }
        self.fields.remove(self.focus);
        self.colleagues_edited = true;
        true
    }

    /// 粘贴进光标所在栏。
    pub fn paste(&mut self, pasted: &str) -> bool {
        if self.busy || self.on_buttons() {
            return false;
        }
        let at = self.focus;
        #[cfg(not(feature = "me"))]
        if let Some(share) = self.share.as_deref_mut() {
            let slot = share.slots().get(at).copied();
            return slot.is_some_and(|slot| share.type_text(slot, pasted));
        }
        self.fields[at]
            .value
            .extend(pasted.chars().filter(|c| !c.is_control()));
        true
    }
}

/// `question.confirm` 失败后怎么办（纯函数）。
#[derive(Debug, PartialEq, Eq)]
pub enum Next {
    /// 收起卡片，给这句话。
    Close(String),
    /// 卡留着可以再点，给这句话。
    Keep(String),
    /// 别处正在执行：保持「执行中」，不重发。
    StayBusy(String),
    /// 定位到字段让本人改。
    Field { field: String, text: String },
    /// 同事没对上账号。
    Unresolved { names: Vec<String>, text: String },
    /// 换过账号：重新看卡，卡留着（只能取消）；看卡也失败就收起。
    Reprepare(String),
}

pub fn after_error(error: &RemoteError, cancelling: bool) -> Next {
    #[cfg(not(feature = "me"))]
    if let Some(next) = share_keys::share_next(error) {
        return next;
    }
    let extra = &error.extra;
    match error.code.as_str() {
        codes::NOT_FOUND => Next::Close(t!("tui:confirm.notFound")),
        codes::UNSUPPORTED_KIND => Next::Keep(t!("tui:confirm.unsupportedKind")),
        codes::BUSY => Next::StayBusy(t!("tui:confirm.busy")),
        codes::ALREADY_RESOLVED => Next::Close(t!(
            "tui:confirm.alreadyResolved",
            marker = text(extra, fields::MARKER)
        )),
        codes::BUSY_PHONE => Next::Keep(t!("tui:confirm.busyPhone")),
        codes::FIELDS_INVALID => {
            let field = text(extra, fields::FIELD).to_owned();
            let line = t!("tui:confirm.fieldsInvalid", field = field);
            Next::Field { field, text: line }
        }
        codes::SCOPE_CHANGED if cancelling => Next::Close(t!("tui:confirm.scopeChanged")),
        codes::SCOPE_CHANGED => Next::Reprepare(t!("tui:confirm.scopeChanged")),
        codes::RECIPIENTS_UNRESOLVED => {
            let names = crate::secret_cards::names(extra, fields::UNRESOLVED);
            let joined = names.join(crate::secret_cards::NAME_SEPARATOR);
            Next::Unresolved {
                text: t!("tui:confirm.unresolved", names = joined),
                names,
            }
        }
        codes::ANSWER_LATE => Next::Close(t!(
            "tui:confirm.answerLate",
            receipt = text(extra, fields::RECEIPT)
        )),
        _ => Next::Keep(error.to_string()),
    }
}

/// 确认 / 取消成功后对话流里那一行：（是不是警告，文字）。`task_action_failed` 也是正常应答，
/// 回执开头是错误码，照样给人看。
pub fn outcome_line(reply: &Value) -> (bool, String) {
    let marker = text(reply, fields::MARKER);
    let receipt = text(reply, fields::RECEIPT);
    if marker == fields::MARKER_ACTION_FAILED {
        return (true, t!("tui:confirm.actionFailed", receipt = receipt));
    }
    if reply.get("accepted").and_then(Value::as_bool) == Some(false) {
        return (true, t!("tui:confirm.answerLate", receipt = receipt));
    }
    if fields::CANCELLED_MARKERS.contains(&marker) {
        return (false, t!("tui:confirm.cancelled"));
    }
    (false, t!("tui:confirm.done", receipt = receipt))
}

#[cfg(test)]
#[path = "confirm_cards_tests.rs"]
mod tests;
