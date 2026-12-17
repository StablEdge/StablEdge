//! Agent Team 的宿主业务主体：图形版 `team_*` 命令（gui 门控）与终端桥 `team.*`
//! （`tui_bridge::team`）共用，本模块不在门控里。
//!
//! 角色、团队、记忆、经验、任务这些纯领域读写本来就在 [`crate::team`]，这里不再包一层；
//! 只收原来留在命令文件里的四段业务：
//! - [`offices`]：办公室列表（`team.db` 绑定 + `user.db` 隐藏 thread 拼接）、新建、删除、
//!   发送前的成员预校验、负责人模型；
//! - [`workspace`]：办公室换项目（自 `team_workspace.rs` 抽出）；
//! - [`lead`]：负责人这一轮还在跑时转交用户的话（自 `team_task.rs` 抽出 HTTP）；
//! - [`knowledge`]：角色资料导入后请 sidecar 解析（自 `team_role_library.rs` 抽出）。
//!
//! 写操作的锁约定同 `thread_manage::*_in_scope`：**调用方**已持账号作用域读锁并核对过令牌
//! （图形版 `account_write_guard`，桥 `manage::write_guard`），这里不再拿；走网络的操作
//! （[`lead`]、[`knowledge`]）调用方只核对作用域、不持锁。
//! 变更通知见 [`notify`]：终端广播与图形版事件各一次。

pub(crate) mod knowledge;
pub(crate) mod lead;
pub(crate) mod notify;
pub(crate) mod offices;
pub(crate) mod workspace;

pub(crate) use crate::commands::team_store::with_store;

/// 办公室 thread id 的前缀（同图形版 `agent-team/constants.ts::OFFICE_THREAD_PREFIX`）。
pub(crate) const OFFICE_THREAD_PREFIX: &str = "office";

/// 这条对话有没有流在跑（流注册表或宿主 turn 表任一登记）。
pub(crate) async fn is_busy(state: &crate::state::AppState, thread_id: &str) -> bool {
    !crate::commands::storage::thread_running::running_threads(state, &[thread_id.to_owned()])
        .await
        .is_empty()
}
