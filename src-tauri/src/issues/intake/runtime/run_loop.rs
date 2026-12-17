//! 轮询循环本体（两种宿主启动时都拉起，见 `host::startup`；经宿主上下文取 `AppState`）。

use super::super::channel_reply::{AppChannelReplier, ChannelReplier};
use super::super::constants::{POLL_INTERVAL_MS, STARTUP_DELAY_MS};
use super::super::credentials::IntakeSecrets;
use super::super::gate::team_edition;
use super::super::judge_client::{JudgeBackend, SidecarJudge};
use super::super::poller::{tick, PollEnv};
use super::super::sources::Endpoints;
use super::{record, wake};
use crate::forge::store::AccountStore;
use crate::issues::mandate::Policy;
use std::time::Duration;

async fn run_once() {
    let state = crate::host::app_state();
    let user_root = state.user_root();
    let secrets = IntakeSecrets::keyring(state.user_hash(), &state.keyring.service_name);
    let generation = *state.sidecar_generation.read().await;
    let sidecar = generation.map(|generation| SidecarJudge { generation });
    let channel = AppChannelReplier;
    let forge = AccountStore::keyring(&user_root, state.user_hash(), &state.keyring.service_name);
    // 回写与拉取的取凭据链是同步的：先把快过期的设备码令牌刷新掉。
    crate::forge::oauth::refresh::refresh_due(&forge).await;
    let env = PollEnv {
        user_root: &user_root,
        team_edition: team_edition(&state.tenant_id()),
        secrets: &secrets,
        endpoints: &Endpoints::default(),
        judge: sidecar.as_ref().map(|s| s as &dyn JudgeBackend),
        policy: &Policy::current(),
        channel: Some(&channel as &dyn ChannelReplier),
        forge: Some(&forge),
    };
    let now = crate::issues::store::now_ms();
    let report = tick(&env, now).await;
    record(&report, now);
}

/// 在 `host::startup::spawn_background_services` 里调用（`AppState` 已注册之后）。
pub fn spawn() {
    // 先记下启动时已有的待处理，之后新出现的才提醒（纯终端宿主）。
    super::super::notify_new::refresh();
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(Duration::from_millis(STARTUP_DELAY_MS)).await;
        loop {
            run_once().await;
            let _ =
                tokio::time::timeout(Duration::from_millis(POLL_INTERVAL_MS), wake().notified())
                    .await;
        }
    });
}
