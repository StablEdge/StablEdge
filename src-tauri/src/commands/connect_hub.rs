//! 连接与账号中心的宿主命令（薄入口）。只有一条只读的总览；任何返回值都不含令牌或密钥。
//! 图形版命令和终端桥（`tui_bridge/manage/connect`）都调 [`overview_inner`]。
//! StablEdge Me 档没有任务同步保险箱，也没有企业身份（按个人版算），Q-604 乙。

use super::issue_store::with_store;
use crate::commands::error::CommandResult;
use crate::connect_hub::service::{self, HubEnv};
use crate::connect_hub::types::ConnectHubOverview;
use crate::forge::store::AccountStore;
#[cfg(not(feature = "me"))]
use crate::issues::sync::credentials::{CredentialVault, KeyringSyncSecrets};
#[cfg(not(feature = "me"))]
use crate::issues::sync::runner::team_edition;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

/// 总览：全部平台的目录、已保存的身份、各用途指向哪和实际用的是谁。
/// 某一处读不出来时对应的卡片标 `readFailed`，命令本身只在任务库打不开时失败。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn connect_hub_overview(state: State<'_, AppState>) -> CommandResult<ConnectHubOverview> {
    overview_inner(&state).await
}

/// 总览的实现（不带 tauri 类型）。
pub(crate) async fn overview_inner(state: &AppState) -> CommandResult<ConnectHubOverview> {
    #[cfg(not(feature = "me"))]
    let team = team_edition(state).await;
    #[cfg(feature = "me")]
    let team = false;
    let scope = state.user_hash();
    let service_name = state.keyring.service_name.clone();
    with_store(state.user_root(), move |conn, root| {
        #[cfg(not(feature = "me"))]
        let secrets = KeyringSyncSecrets::new(&service_name);
        #[cfg(not(feature = "me"))]
        let vault = CredentialVault {
            store: &secrets,
            user_scope: &scope,
        };
        let forge = AccountStore::keyring(root, scope.clone(), &service_name);
        let env = HubEnv {
            #[cfg(not(feature = "me"))]
            vault: &vault,
            forge: Some(&forge),
            team_edition: team,
        };
        Ok(service::overview(conn, &env))
    })
    .await
}
