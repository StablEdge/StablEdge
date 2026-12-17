//! 盖在聊天画面上的浮层（每支各自的面板、确认卡）。从 `app/mod.rs` 拆出，
//! 引用路径仍是 `crate::app::Overlay`。团队版才有的两种（办公室与团队、内容合规告知）跟 `feature = "me"`
//! 关掉，类型经登记点 `team_gate` 取。

use super::ModePicker;
use crate::models::ModelPicker;
use crate::slash::SlashMenu;

pub enum Overlay {
    Slash(SlashMenu),
    Model(ModelPicker),
    Mode(ModePicker),
    Mobile(crate::mobile::MobilePanel),
    Help,
    Focus(Box<crate::focus::Panel>),
    OAuth(Box<crate::oauth::OAuthPanel>),
    Manage(Box<crate::manage::ManageOverlay>),
    ThreadsManage(Box<crate::threads_manage::ManageCard>),
    Connect(Box<crate::connect::ConnectOverlay>),
    SyncPanels(Box<crate::sync_panels::SyncOverlay>),
    /// `/git`、`/branches`（方案 C 支10a）。
    Git(Box<crate::git_panel::GitOverlay>),
    /// 掩码输入凭据（`/ssh`、`/im` 要密码或凭据时弹，支9a）。
    Secret(Box<crate::projects::SecretPrompt>),
    /// 删除办公室、团队、角色及角色资料的确认卡（支3）。
    #[cfg(not(feature = "me"))]
    Team(Box<crate::team_gate::TeamCard>),
    /// `/recover`、`/reset-data`（方案 C 支5b）。
    AccountData(Box<crate::account_data::AccountDataOverlay>),
    /// `/memory`、`/thread-memory`、`/rules`、`/sandbox-network`（支8b）。
    Memory(Box<crate::memory_panel::MemoryOverlay>),
    /// `/models`：StablEdge Me 的模型配置（W4b）。
    #[cfg(feature = "me")]
    MeModels(Box<crate::me_models::MeModels>),
    /// 企业内容合规检测的一次性说明（Q-314 §8）。
    #[cfg(not(feature = "me"))]
    AuditNotice(Box<crate::team_gate::AuditCard>),
}
