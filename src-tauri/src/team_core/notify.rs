//! 团队数据的变更通知 `team_changed {kind, id?}`：终端客户端经桥广播收一份，图形版经
//! `HostContext::emit` 收一份（办公室列表与团队设置页据此重读）。
//!
//! 只有终端桥写完调用；图形版自己的写命令不发——前端写完已经就地更新了列表，再收一份
//! 只会和它的乐观更新撞车。

use serde_json::{json, Value};

use crate::ipc::constants::events::TEAM_CHANGED;

/// `kind` 的取值。
pub(crate) mod kinds {
    pub const OFFICE: &str = "office";
    pub const TEAM: &str = "team";
    pub const ROLE: &str = "role";
    pub const ROLE_MEMORY: &str = "role_memory";
    pub const ROLE_EXPERIENCE: &str = "role_experience";
    pub const ROLE_KNOWLEDGE: &str = "role_knowledge";
}

const FIELD_KIND: &str = "kind";
const FIELD_ID: &str = "id";

/// 通知载荷。
pub(crate) fn payload(kind: &str, id: Option<&str>) -> Value {
    let mut data = json!({ FIELD_KIND: kind });
    if let Some(id) = id {
        data[FIELD_ID] = Value::from(id);
    }
    data
}

/// 发给图形版；宿主上下文没注册（单测、早期启动）时只记 debug。终端那一份由桥自己广播
/// （`tui_bridge::team::notify_changed`），这里不碰桥的内部。
pub(crate) fn emit_to_gui(kind: &str, id: Option<&str>) {
    let ctx = match crate::host::context() {
        Ok(ctx) => ctx,
        Err(error) => {
            tracing::debug!(%error, "team_changed not sent: no host context");
            return;
        }
    };
    if let Err(error) = ctx.emit(TEAM_CHANGED, payload(kind, id)) {
        tracing::debug!(?error, "team_changed not sent");
    }
}
