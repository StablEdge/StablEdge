//! `/issues` 里要先输入的操作：输入交出后拼参数发出去；停止在写完原因后还要再确认一次。

use serde_json::{json, Value};

#[cfg(not(feature = "me"))]
use super::colleague_params;
use super::list::IssuesPanel;
use super::prompt::{confirm, write};
use crate::i18n::t;
use crate::protocol::issues::{self as m, fields as f, issue as i};
use crate::sync_panels::Action;

/// 正在输入什么。
pub enum Edit {
    /// 新建本人的待办：标题、说明。
    Create,
    Reply {
        id: String,
    },
    /// 验收打回：原因。
    Reject {
        id: String,
    },
    /// 停止：原因（选填），然后确认。
    Stop {
        id: String,
    },
    /// 发送回写：改过的正文。
    WritebackSend {
        effect_id: String,
    },
    /// 同事任务的操作：附言（只有团队版有）。
    #[cfg(not(feature = "me"))]
    Colleague {
        share_uuid: String,
        action: &'static str,
    },
}

/// 新建任务的入参（同图形版新建弹窗；终端只建本人的待办）。
pub fn create_input(title: &str, description: &str) -> Value {
    json!({
        i::TITLE: title,
        i::DESCRIPTION: description,
        i::ACCEPTANCE: "",
        i::PRIORITY: i::DEFAULT_PRIORITY,
        i::ASSIGNEE_KIND: i::ASSIGNEE_SELF,
        i::MERGE_ON_ACCEPT: false,
        i::LINKS: [],
    })
}

impl IssuesPanel {
    /// 输入交出：必填的空着就不发（输入已关）。
    pub(super) fn submit(&mut self, values: Vec<String>, edit: Edit) -> Action {
        let mut values = values.into_iter().map(|value| value.trim().to_owned());
        let first = values.next().unwrap_or_default();
        let done = "tui:issues.saved";
        let request = match edit {
            Edit::Create if first.is_empty() => return Action::Stay,
            Edit::Create => {
                let description = values.next().unwrap_or_default();
                let input = create_input(&first, &description);
                write(
                    m::ISSUES_CREATE,
                    json!({ f::INPUT: input }),
                    "tui:issues.created",
                )
            }
            Edit::Reply { .. } | Edit::Reject { .. } if first.is_empty() => return Action::Stay,
            Edit::Reply { id } => {
                write(m::ISSUES_REPLY, json!({ f::ID: id, f::TEXT: first }), done)
            }
            Edit::Reject { id } => write(
                m::ISSUES_REVIEW,
                json!({ f::ID: id, f::ACCEPT: false, f::REASON: first }),
                done,
            ),
            Edit::Stop { id } => {
                let mut params = json!({ f::ID: id, f::CONFIRM: true });
                if !first.is_empty() {
                    params[f::REASON] = Value::from(first);
                }
                let text = t("tui:issues.stopConfirm");
                self.prompt = Some(confirm(text, m::ISSUES_STOP, params, "tui:issues.stopped"));
                return Action::Stay;
            }
            Edit::WritebackSend { effect_id } => write(
                m::ISSUES_WRITEBACK_SEND,
                json!({ f::EFFECT_ID: effect_id, f::BODY: first }),
                done,
            ),
            #[cfg(not(feature = "me"))]
            Edit::Colleague { share_uuid, action } => {
                let params = colleague_params(&share_uuid, action, Some(&first));
                write(m::COLLEAGUE_TASK_ACTION, params, done)
            }
        };
        Action::Call(request)
    }
}
