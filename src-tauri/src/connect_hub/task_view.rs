//! 任务侧（任务同步、派任务进来）在中心里的投影：入参与结果的形状，以及飞书渠道卡上的「派任务进来」。
//!
//! 全部只读：绑定仍在接单设置里。内置平台的任务同步投影（代码托管 / 飞书项目，凭据在任务同步的
//! 保险箱里）只属于团队版（Q-604 乙），在 `issues::platform::adapters::connect_task_view`；StablEdge Me 档
//! 这两张卡没有任务侧内容。

use super::constants::IDENTITY_LARK_CHANNEL_PREFIX;
use super::types::{ConnectBinding, ConnectBindingUsage, ConnectIdentity};
#[cfg(not(feature = "me"))]
use crate::forge::store::AccountStore;
use crate::forge::types::ForgeAccountInfo;
use crate::issues::intake::settings::IntakeSettings;
use rusqlite::Connection;

/// 任务同步保险箱（只读），只有团队版有。
#[cfg(not(feature = "me"))]
pub type Vault<'a> = crate::issues::sync::credentials::CredentialVault<'a>;

/// 任务侧投影要读的几处。
pub struct TaskSources<'a> {
    /// 任务库（只有团队版的同步投影读）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub conn: &'a Connection,
    #[cfg(not(feature = "me"))]
    pub vault: &'a Vault<'a>,
    /// 代码托管账号存储（任务同步问取凭据链用，只有团队版读）。
    #[cfg(not(feature = "me"))]
    pub forge: Option<&'a AccountStore>,
    /// 代码托管账号；读失败时为空（失败由调用方记在代码托管的卡片上）。
    pub accounts: &'a [ForgeAccountInfo],
    /// 接单设置；读失败时为 `None`。
    pub intake: Option<&'a IntakeSettings>,
}

/// 一个平台任务侧的投影结果。
#[derive(Default)]
pub struct TaskSection {
    pub identities: Vec<ConnectIdentity>,
    pub bindings: Vec<ConnectBinding>,
    pub read_failed: bool,
}

/// 飞书渠道卡上的「派任务进来」：没有自己的凭据，只引用远端控制里的一个飞书账号。
pub fn lark_intake(src: &TaskSources<'_>) -> TaskSection {
    let Some(intake) = src.intake else {
        return TaskSection {
            read_failed: true,
            ..TaskSection::default()
        };
    };
    let account = intake.feishu.account_id.trim();
    let binding = ConnectBinding {
        usage: ConnectBindingUsage::IssueIntake,
        targets: intake.feishu.chat_ids.clone(),
        enabled: intake.feishu.enabled,
        identity_id: (!account.is_empty())
            .then(|| format!("{IDENTITY_LARK_CHANNEL_PREFIX}{account}")),
        identity_ambiguous: false,
    };
    TaskSection {
        bindings: vec![binding],
        ..TaskSection::default()
    }
}
