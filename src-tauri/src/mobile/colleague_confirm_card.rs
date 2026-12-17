//! 可在手机上确认的同事卡（转发确认 / 派待办确认）：前端登记的形状、登记校验、下行表单 body
//! （同事三线接口 §6，帧格式与密钥卡 §6.22 同一套规则）。
//!
//! 表单里只有前端已经脱敏好的预览，宿主再按上限裁一次；收件人、内容范围手机都改不了。
use serde::{Deserialize, Serialize};
use specta::Type;

/// 题目文字、手机留言的上限（与密钥卡 `TITLE_MAX_CHARS`、转发留言上限一致）。
pub const TITLE_MAX_CHARS: usize = 500;
pub const NOTE_MAX_CHARS: usize = 500;
/// 预览上限：手机只用来核对发的是什么，完整内容在电脑上看。
pub const PREVIEW_MAX_CHARS: usize = 2_000;
/// 一张卡最多几位收件人（转发与派待办上限的较大者）。
pub const MAX_RECIPIENTS: usize = 10;
/// need id 前缀（snapshot `NEED_QUESTION`）。
pub const NEED_PREFIX: &str = "q:";

/// 两种可在手机上确认的同事卡；取值与卡片的 `input_kind` 相同。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MobileColleagueKind {
    ShareConfirm,
    TaskDispatchConfirm,
}

impl MobileColleagueKind {
    /// 手机提交时必须带的 `action`。
    pub fn action(self) -> &'static str {
        match self {
            Self::ShareConfirm => "send",
            Self::TaskDispatchConfirm => "dispatch",
        }
    }

    /// 手机成功回执里的 `outcome`。
    pub fn outcome(self) -> &'static str {
        match self {
            Self::ShareConfirm => "sent",
            Self::TaskDispatchConfirm => "dispatched",
        }
    }
}

/// 收件人匹配结果：`ok` 唯一匹配；`ambiguous` 重名；`missing` 找不到。后两种手机上不能发。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MobileColleagueRecipientState {
    Ok,
    Ambiguous,
    Missing,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MobileColleagueRecipient {
    pub name: String,
    #[serde(default)]
    pub uuid: Option<String>,
    pub state: MobileColleagueRecipientState,
}

/// 派待办卡的任务摘要。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MobileColleagueTask {
    pub title: String,
    #[serde(default)]
    pub description: String,
    /// 截止时刻（Unix 毫秒）。
    #[serde(default)]
    pub due_at: Option<i64>,
}

/// 前端登记的一张卡（来自桌面卡片的题面和收件人匹配结果）。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MobileColleagueCard {
    /// `q:<questionId>`，与 snapshot 的 need id 相同。
    pub need_id: String,
    pub conversation_id: String,
    pub kind: MobileColleagueKind,
    pub title: String,
    pub recipients: Vec<MobileColleagueRecipient>,
    /// 前端按桌面卡片同一套规则脱敏后的预览；派待办卡为空。
    #[serde(default)]
    pub preview: String,
    /// Agent 拟的留言；只有转发卡有，手机可以改。
    #[serde(default)]
    pub note: Option<String>,
    /// 派待办卡才有。
    #[serde(default)]
    pub task: Option<MobileColleagueTask>,
    /// 截止时刻（Unix 毫秒）；`None` 为不限时。
    #[serde(default)]
    pub expires_at: Option<i64>,
}

impl MobileColleagueCard {
    /// 有重名或找不到的收件人：手机上不能发，回桌面处理。
    pub fn unresolved(&self) -> bool {
        self.recipients
            .iter()
            .any(|r| r.state != MobileColleagueRecipientState::Ok)
    }
}

/// 桌面卡片抢锁的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MobileColleagueClaim {
    /// 没登记（没有有能力的手机），桌面照常处理。
    NotArmed,
    /// 桌面抢到了，处理完用 `mobile_colleague_settle` 关闭或放回。
    Claimed,
    /// 手机正在确认，桌面不要再处理。
    Phone,
}

/// 登记参数是否合法；出错时返回字段名。
pub fn validate(card: &MobileColleagueCard) -> Result<(), &'static str> {
    if !card.need_id.starts_with(NEED_PREFIX) || card.need_id.len() == NEED_PREFIX.len() {
        return Err("needId");
    }
    if card.recipients.is_empty() || card.recipients.len() > MAX_RECIPIENTS {
        return Err("recipients");
    }
    let is_dispatch = card.kind == MobileColleagueKind::TaskDispatchConfirm;
    if is_dispatch != card.task.is_some() {
        return Err("task");
    }
    if is_dispatch && card.note.is_some() {
        return Err("note");
    }
    Ok(())
}

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// `colleague.form` 的 body：只带白名单字段，预览与文字按上限裁。
pub fn form_body(card: &MobileColleagueCard, token: &str) -> serde_json::Value {
    let recipients: Vec<serde_json::Value> = card
        .recipients
        .iter()
        .map(|r| serde_json::json!({ "name": r.name, "uuid": r.uuid, "state": r.state }))
        .collect();
    let mut body = serde_json::json!({
        "need_id": card.need_id,
        "conversation_id": card.conversation_id,
        "card_token": token,
        "kind": card.kind,
        "title": clip(&card.title, TITLE_MAX_CHARS),
        "recipients": recipients,
        "preview": clip(&card.preview, PREVIEW_MAX_CHARS),
        "expires_at": card.expires_at,
    });
    if let Some(note) = &card.note {
        body["note"] = serde_json::json!(clip(note, NOTE_MAX_CHARS));
    }
    if let Some(task) = &card.task {
        body["task"] = serde_json::json!({
            "title": clip(&task.title, TITLE_MAX_CHARS),
            "description": clip(&task.description, PREVIEW_MAX_CHARS),
            "due_at": task.due_at,
        });
    }
    body
}

/// `colleague.form.closed` 的 body。
pub fn closed_body(need_id: &str, reason: &str) -> serde_json::Value {
    serde_json::json!({ "need_id": need_id, "reason": reason })
}
