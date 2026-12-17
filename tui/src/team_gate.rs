//! 登记点（me-strip [registry]）：终端客户端里只有团队版才有的几块——登录与改密、跟随登录态、
//! 账号服务（邀请码、额度、知识库）、内容合规告知、办公室与团队的命令和输入。
//!
//! 本体在各自的模块里，团队版照常编；StablEdge Me 不编这些模块（`lib.rs`、`protocol.rs` 里对应的
//! `mod` 行跟 `feature = "me"` 关掉，导出时整个剥掉）。别处要用到它们的类型和自由函数，一律经这里取：
//! - 类型（登录表单、各面板、确认卡）只在团队版存在，用到它们的字段、枚举变体、`match` 分支跟同样的
//!   `cfg(not(feature = "me"))`；
//! - 共用代码里一定会走到的调用（发消息、按键、打开对话、登录态取值），Me 档在这里给出空实现，
//!   行为等于「不在办公室、没有账号服务、本机身份」。

use serde_json::Value;

use crate::protocol::host_info::HostInfo;
use crate::transcript::Block;

#[cfg(not(feature = "me"))]
pub(crate) use crate::account_services::{JoinPanel, KbPanel, QuotaPanel};
#[cfg(not(feature = "me"))]
pub(crate) use crate::audit_notice::{status_mark as audit_status_mark, AuditCard, AuditNotice};
#[cfg(not(feature = "me"))]
pub(crate) use crate::login::{LoginForm, SessionDays};
#[cfg(not(feature = "me"))]
pub(crate) use crate::password_change::flagged as must_change_password;
#[cfg(not(feature = "me"))]
pub(crate) use crate::team::{office::Office, TeamCard, TeamState};

/// `turn.send` 失败后要撤回用户块、把话放回输入框的错误（别处在跑这一轮、办公室发不出）。
#[cfg(not(feature = "me"))]
pub(crate) use crate::team::keeps_draft;
/// 登录态里的身份是不是个人账号（Q-305）；记下它（`/join` 只对个人账号列）。
#[cfg(not(feature = "me"))]
pub(crate) use crate::{account_services::publish_personal, auth_sync::personal};

/// `hello` 之后各团队面板按宿主能力登记自己的命令（`App::apply_hello`）。
#[cfg(not(feature = "me"))]
pub(crate) fn publish_available(host: &HostInfo) {
    crate::inbox::publish_available(host);
    crate::notices::publish_available(host);
    crate::team::publish_available(host);
    crate::account_services::publish_available(host);
}

/// 负责人团队工具的入参摘要；不是团队工具为 `None`（`summary::tool_summary`）。
#[cfg(not(feature = "me"))]
pub(crate) fn team_tool_summary(tool: &str, input: &Value) -> Option<String> {
    use crate::team::feed;
    feed::is_team_tool(tool).then(|| feed::tool_summary(tool, input))
}

/// 负责人团队工具的结果行、验收行换标题（`transcript::tools`）。
#[cfg(not(feature = "me"))]
pub(crate) use crate::team::feed::{result_line as team_result_line, retitle as team_retitle};

/// 办公室成员结束时另起的一行（要负责人定夺是提示，没做完是警告）；普通子代理为 `None`。
#[cfg(not(feature = "me"))]
pub(crate) fn member_note(frame: &Value) -> Option<Block> {
    use crate::team::feed::{self, MemberNote};
    Some(match feed::member_note(frame)? {
        MemberNote::AsksLead(text) => Block::Notice(text),
        MemberNote::Failed(text) => Block::Warn(text),
    })
}

/// `/use <id>` 认办公室对话的 id。
#[cfg(not(feature = "me"))]
pub(crate) fn is_office_thread(id: &str) -> bool {
    id.starts_with(crate::protocol::team::OFFICE_THREAD_PREFIX)
}

/// Me 档：没有这些面板。
#[cfg(feature = "me")]
pub(crate) fn publish_available(_host: &HostInfo) {}

/// Me 档：没有办公室负责人，也就没有团队工具、成员说明行、办公室对话。
#[cfg(feature = "me")]
pub(crate) fn team_tool_summary(_tool: &str, _input: &Value) -> Option<String> {
    None
}

#[cfg(feature = "me")]
pub(crate) fn team_result_line(_tool: &str, _output: &str) -> Option<String> {
    None
}

#[cfg(feature = "me")]
pub(crate) fn team_retitle(_tool: &str, _summary: &str, _output: &str) -> Option<String> {
    None
}

#[cfg(feature = "me")]
pub(crate) fn member_note(_frame: &Value) -> Option<Block> {
    None
}

#[cfg(feature = "me")]
pub(crate) fn is_office_thread(_id: &str) -> bool {
    false
}

/// Me 档：本机身份（`principal_kind = local`），不算个人账号。
#[cfg(feature = "me")]
pub(crate) fn personal(_status: &Value) -> bool {
    false
}

/// Me 档：没有 `/join`。
#[cfg(feature = "me")]
pub(crate) fn publish_personal(_personal: bool) {}

/// Me 档：只剩「别处正在跑这一轮」（`TURN_BUSY`），没有办公室的几种。
#[cfg(feature = "me")]
pub(crate) fn keeps_draft(code: &str) -> bool {
    code == crate::protocol::codes::TURN_BUSY
}

/// Me 档：不在办公室。共用代码（按键、发消息、打开对话、转录标签）走到的办公室入口都是空的。
#[cfg(feature = "me")]
impl crate::app::App {
    /// 当前对话不会是办公室。
    pub fn in_office(&self) -> bool {
        false
    }

    /// `@` 补全列表没开。
    pub fn mention_open(&self) -> bool {
        false
    }

    pub fn sync_mention(&mut self) {}

    /// 不收键，交给后面。
    pub fn mention_key(&mut self, _key: crossterm::event::KeyEvent) -> bool {
        false
    }

    pub fn remember_member_chips(&mut self, _text: &str, _member_ids: Vec<String>) {}

    /// 没有负责人标签。
    pub fn lead_label(&self) -> Option<String> {
        None
    }

    /// `turn.send` 不带团队参数。
    pub fn office_turn_params(&mut self, _params: &mut Value, _text: &str) {}

    /// 一轮在跑时又说了一句：照常排队。
    pub fn queued_note(&mut self, _text: &str) -> Option<&'static str> {
        Some("tui:chat.queued")
    }

    /// 打开的对话不会是办公室。
    pub(crate) fn adopt_office(&mut self, _history: &Value) {}
}
